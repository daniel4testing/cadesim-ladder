// How the bot looks: message cards in the website's colours, with each rank's ship beside them,
// and the bot's own profile picture and banner. The pictures are in public/bot.

import { one, run } from "./db.js";
import { api } from "./discord.js";

export const SITE = "https://cadesim.ostras.net"; // where Discord fetches the pictures from
export const COLOUR = { battle: 0xa8281c, plain: 0xdcd5c1, won: 0xa9c795, lost: 0xe79482, quiet: 0x33444b };

// The same ship for each rank as on the website (SHIP_OF in public/index.html)
const SHIPS = [[1400, "grand-frigate"], [1200, "war-frigate"], [1100, "war-brig"], [1000, "dhow"], [900, "cutter"], [-Infinity, "sloop"]];
const shipUrl = (rating) => `${SITE}/bot/rank-${SHIPS.find(([min]) => rating >= min)[1]}.png`;

/** A message card (a Discord embed). `ship` is a rating: that rank's ship is shown beside the text. */
export function card({ title, text, colour = COLOUR.plain, ship, small, url, fields, image }) {
  return {
    color: colour,
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    ...(text ? { description: text.slice(0, 4000) } : {}),
    ...(fields?.length ? { fields } : {}),
    ...(ship != null ? { thumbnail: { url: shipUrl(ship) } } : {}),
    ...(image ? { image: { url: `${SITE}/bot/${image}.png` } } : {}),
    ...(small ? { footer: { text: small } } : {}),
  };
}

// ---------- The bot's profile ----------

const PROFILE_VERSION = "1"; // raise this after changing avatar.png or banner.png
const ABOUT = `One Cadesim ladder for every flag: duels and team battles.\nJoin with /cadesim register\n${SITE}`;

/** Gives the bot its picture and banner, once per version. Discord limits how often these can change,
 *  so a failure isn't retried: the reason is kept in the meta table, under profile_error. */
export async function applyProfile(env) {
  const done = await one(env, "SELECT value FROM meta WHERE key = 'profile_version'");
  if (done?.value === PROFILE_VERSION) return;
  const keep = (key, value) => run(env, "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  await keep("profile_version", PROFILE_VERSION);
  try {
    const [avatar, banner] = await Promise.all([picture(env, "avatar"), picture(env, "banner")]);
    await api(env, "/users/@me", "PATCH", { avatar, banner });
    const app = await api(env, "/applications/@me");
    await api(env, "/applications/@me", "PATCH", { icon: avatar, ...(app.description ? {} : { description: ABOUT }) });
    await keep("profile_error", "");
  } catch (err) {
    await keep("profile_error", err.message.slice(0, 500));
    throw err;
  }
}

async function picture(env, name) {
  const res = await env.ASSETS.fetch(new Request(`${SITE}/bot/${name}.png`));
  if (!res.ok) throw new Error(`${name}.png answered ${res.status}`);
  let text = "";
  for (const byte of new Uint8Array(await res.arrayBuffer())) text += String.fromCharCode(byte);
  return `data:image/png;base64,${btoa(text)}`;
}
