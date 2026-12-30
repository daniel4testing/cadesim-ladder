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
export const update = (content, embeds = []) => ({ type: 7, data: { content, embeds, components: [], allowed_mentions: { parse: [] } } });

export const userOf = (i) => (i.member?.user || i.user).id;
export const isManager = (i) => (BigInt(i.member?.permissions || "0") & MANAGER) !== 0n;

// Posts a message with one file attached (e.g. a screenshot). `payload` is the usual message JSON.
export async function postWithFile(env, channelId, payload, file) {
  const form = new FormData();
  form.append("payload_json", JSON.stringify({ ...payload, attachments: [{ id: 0, filename: file.name }] }));
  form.append("files[0]", new Blob([file.bytes], { type: file.type }), file.name);
  const res = await fetch(`${API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "User-Agent": "DiscordBot (https://github.com/cadesim-ladder, 1.0)" },
    body: form,
  });
  if (!res.ok) throw new Error(`Discord POST /channels/${channelId}/messages answered ${res.status}: ${await res.text()}`);
  return res.json();
}

// Screenshots: images only, up to 8 MB (Discord's limit for bots is 10 MB)
export const PROOF_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
export const PROOF_MAX_BYTES = 8 * 1024 * 1024;

// When a Discord file link stops working (they expire after about a day): the "ex" part, in seconds
export function linkExpiry(url) {
  try {
    const ex = new URL(url).searchParams.get("ex");
    return ex ? parseInt(ex, 16) * 1000 : Date.now() + 12 * 3600000;
  } catch {
    return Date.now();
  }
}

/**
 * Sends someone a direct message from the bot. Only works if they share a server with the bot and
 * allow DMs from server members; returns false (quietly) when Discord refuses.
 */
export async function dm(env, userId, payload) {
  try {
    const channel = await api(env, "/users/@me/channels", "POST", { recipient_id: userId });
    await api(env, `/channels/${channel.id}/messages`, "POST", { allowed_mentions: { parse: [] }, ...payload });
    return true;
  } catch (err) {
    console.log(`Couldn't DM ${userId} (they may not allow DMs):`, err.message.slice(0, 160));
    return false;
  }
}
