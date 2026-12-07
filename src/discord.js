// Small helpers for talking to Discord.

const API = "https://discord.com/api/v10";
export const EPHEMERAL = 64;
const MANAGER = (1n << 3n) | (1n << 5n); // Administrator or Manage Server

// Discord signs every request it sends us; anything not signed by Discord is rejected
export async function verifyRequest(request, body, publicKey) {
  const signature = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!signature || !timestamp || !publicKey) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hex(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hex(signature), new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}
const hex = (s) => new Uint8Array(s.match(/../g).map((b) => parseInt(b, 16)));

export async function api(env, path, method = "GET", body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "User-Agent": "DiscordBot (https://github.com/cadesim-ladder, 1.0)",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`Discord ${method} ${path} answered ${res.status}: ${await res.text()}`);
  return res.json();
}

export const json = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

// A reply in the channel. Mentions show as names but only the users in `ping` are pinged.
export function message(content, { ephemeral = false, ping = [], components, embeds } = {}) {
  return {
    type: 4,
    data: {
      ...(content ? { content } : {}),
      ...(embeds ? { embeds } : {}),
      ...(components ? { components } : {}),
      allowed_mentions: { parse: [], users: ping },
      ...(ephemeral ? { flags: EPHEMERAL } : {}),
    },
  };
}
export const privately = (content) => message(content, { ephemeral: true });

// Replaces the message a button was on, and removes its buttons
export const update = (content) => ({ type: 7, data: { content, components: [], allowed_mentions: { parse: [] } } });

export const userOf = (i) => (i.member?.user || i.user).id;
export const isManager = (i) => (BigInt(i.member?.permissions || "0") & MANAGER) !== 0n;
