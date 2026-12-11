// Signing in to the website with Discord. The session is a signed cookie: the site can trust it
// without storing anything, and it can't be forged without SESSION_SECRET.

import { all, one, run } from "./db.js";
import { api } from "./discord.js";

const COOKIE = "cl_session";
const STATE_COOKIE = "cl_state";
const SESSION_DAYS = 3;
const MANAGER = (1n << 3n) | (1n << 5n); // Administrator or Manage Server

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function key(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET is missing or too short");
  return crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signSession(env, payload) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = b64url(await crypto.subtle.sign("HMAC", await key(env), enc.encode(body)));
  return `${body}.${sig}`;
}

/** The signed-in person, or null. */
export async function readSession(request, env) {
  const raw = cookieValue(request, COOKIE);
  if (!raw || !raw.includes(".")) return null;
  const [body, sig] = raw.split(".");
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(env), fromB64url(sig), enc.encode(body));
    if (!ok) return null;
    const s = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    return s.exp > Date.now() ? s : null;
  } catch {
    return null;
  }
}

function cookieValue(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

const cookie = (name, value, maxAgeSeconds) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

// The Discord app's ID (its "client ID"), looked up once with the bot token
async function appId(env) {
  const saved = await one(env, "SELECT value FROM meta WHERE key = 'app_id'");
  if (saved) return saved.value;
  const app = await api(env, "/applications/@me");
  await run(env, "INSERT INTO meta (key, value) VALUES ('app_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", app.id);
  return app.id;
}

const safeNext = (next) => (typeof next === "string" && /^\/(?!\/)/.test(next) ? next : "/");

/** /auth/login: off to Discord to sign in. */
export async function login(request, env, url) {
  if (!env.DISCORD_CLIENT_SECRET) return new Response("Website sign-in isn't set up yet (DISCORD_CLIENT_SECRET is missing).", { status: 503 });
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const next = safeNext(url.searchParams.get("next"));
  const target = new URL("https://discord.com/oauth2/authorize");
  target.searchParams.set("client_id", await appId(env));
  target.searchParams.set("response_type", "code");
  target.searchParams.set("scope", "identify guilds");
  target.searchParams.set("redirect_uri", `${url.origin}/auth/callback`);
  target.searchParams.set("state", state);
  target.searchParams.set("prompt", "none");
  return new Response(null, {
    status: 302,
    headers: { Location: target.toString(), "Set-Cookie": cookie(STATE_COOKIE, `${state}|${encodeURIComponent(next)}`, 600) },
  });
}

/** /auth/callback: Discord sends people back here after they approve. */
export async function callback(request, env, url) {
  const saved = cookieValue(request, STATE_COOKIE) || "";
  const [state, nextEnc] = saved.split("|");
  if (!state || url.searchParams.get("state") !== state) return page("That sign-in link expired. Please try again.", 400);
  if (url.searchParams.get("error")) return redirect("/");
  const code = url.searchParams.get("code");
  if (!code) return page("Discord didn't send a sign-in code. Please try again.", 400);

  const tokenRes = await fetch("https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: await appId(env), client_secret: env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code",
      code, redirect_uri: `${url.origin}/auth/callback`,
    }),
  });
  if (!tokenRes.ok) {
    console.error("Sign-in token exchange failed:", tokenRes.status, await tokenRes.text());
    return page("Discord didn't accept the sign-in. Please try again.", 502);
  }
  const { access_token } = await tokenRes.json();
  const asUser = (path) => fetch(`https://discord.com/api/v10${path}`, { headers: { Authorization: `Bearer ${access_token}` } }).then((r) => {
    if (!r.ok) throw new Error(`${path} answered ${r.status}`);
    return r.json();
  });
  const [me, guilds] = await Promise.all([asUser("/users/@me"), asUser("/users/@me/guilds")]);

  // Only the servers that use the ladder matter, and where this person is a manager
  const ladder = new Set((await all(env, "SELECT guild_id FROM guilds")).map((g) => g.guild_id));
  const mine = guilds.filter((g) => ladder.has(g.id));
  const session = {
    uid: me.id,
    username: me.username,
    name: me.global_name || me.username,
    guilds: mine.map((g) => g.id),
    managers: mine.filter((g) => g.owner || (BigInt(g.permissions || "0") & MANAGER) !== 0n).map((g) => g.id),
    exp: Date.now() + SESSION_DAYS * 86400000,
  };
  await run(env, "UPDATE players SET username = ? WHERE user_id = ?", me.username, me.id);
  const headers = new Headers({ Location: safeNext(decodeURIComponent(nextEnc || "/")) });
  headers.append("Set-Cookie", cookie(COOKIE, await signSession(env, session), SESSION_DAYS * 86400));
  headers.append("Set-Cookie", cookie(STATE_COOKIE, "", 0));
  return new Response(null, { status: 302, headers });
}

export function logout() {
  return new Response(null, { status: 302, headers: { Location: "/", "Set-Cookie": cookie(COOKIE, "", 0) } });
}

const redirect = (to) => new Response(null, { status: 302, headers: { Location: to } });
const page = (text, status) => new Response(`<!doctype html><meta charset="utf-8"><title>Cadesim Ladder</title><p style="font:18px system-ui;margin:3rem auto;max-width:30rem">${text} <a href="/">Back to the ladder</a></p>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
