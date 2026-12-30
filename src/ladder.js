// The Cadesim ladder: one ladder shared by every server the bot is in.
// Players register once (tied to their Discord user ID, so they're the same pirate
// everywhere), report results, the other side confirms, and everyone gets an Elo rating.
// Duels and team battles are rated separately. The server a pirate registers in is
// their home server, whose own ladder lists them.

import { COMMANDS, COMMANDS_VERSION } from "./commands.js";
import { all, one, run, stmt, marks, logActivity } from "./db.js";
import { card, COLOUR, SITE } from "./look.js";
import { shownGoals } from "./goals.js";
import { api, message, privately, update, userOf, isManager, postWithFile, PROOF_TYPES, PROOF_MAX_BYTES, linkExpiry, dm } from "./discord.js";

export const START_RATING = 1050; // the middle of Respected
const PROVISIONAL_GAMES = 5; // shown as provisional until this many games
const FAST_GAMES = 10; // the first games move a rating faster, so new players find their level
const K_FAST = 40;
const K_NORMAL = 24;
const DAILY_RATED_LIMIT = 3; // rated games per day between the same players (more still count as wins/losses)
export const AUTO_CONFIRM_HOURS = 24; // unconfirmed results count after this long
export const CHALLENGE_HOURS = 24; // a challenge can be accepted for this long
const QUEUE_MINUTES = 60; // a "looking for a duel" post stays open this long
const WEEKLY_DAY = 1; // Monday (0 = Sunday)
const WEEKLY_HOUR_UTC = 17; // the weekly post goes out from this hour (UTC)
const LADDER_SIZE = 10;
// Cadesim fills empty places in a team battle with bots. A bot counts towards its team's strength
// at this rating, but isn't a player: it has no rating of its own and isn't on the ladder.
export const BOT_RATING = 900;
export const MAX_TEAM = 4;

// Rank names from Puzzle Pirates' own standings
export const TIERS = [
  [1500, "Ultimate"], [1400, "Legendary"], [1300, "Grand-Master"], [1200, "Renowned"],
  [1100, "Master"], [1000, "Respected"], [900, "Distinguished"], [800, "Able"], [-Infinity, "Piddling"],
];
export const tier = (r) => TIERS.find(([min]) => r >= min)[1];
export const MODE_NAME = { duel: "Duel", team: "Team battle" };
// Display names: the player's choice (their pirate name, a nickname…), 2 to 24 characters
const NAME_RULE = /^[\p{L}\p{N}][\p{L}\p{N}'\- _.]{1,23}$/u;
export const NAME_HELP = "Display names can use letters, numbers, spaces, hyphens, dots, underscores and apostrophes (2 to 24 characters).";

// ---------- Entry point for slash commands, buttons and autocomplete ----------

// origin is the bot's own web address, used to link to the leaderboard site
export async function handle(i, env, origin, ctx) {
  if (!i.guild_id) return privately("Use the Cadesim ladder in a server, not in DMs.");
  rememberUsername(env, i.member?.user || i.user, ctx);
  try {
    if (i.type === 4) return { type: 8, data: { choices: await suggest(i, env) } };
    if (i.type === 3) return await button(i, env, ctx);
    if (i.type !== 2) return privately("I don't know that.");

    if (i.data.name === "cadesim-setup") return await setup(i, env);
    if (i.data.name === "cadesim-admin") return await admin(i, env, ctx);
    if (i.data.name !== "cadesim") return privately("I don't know that command.");

    const guild = await one(env, "SELECT channel_id FROM guilds WHERE guild_id = ?", i.guild_id);
    if (!guild) return privately("The ladder isn't set up in this server yet. A server manager can do it with `/cadesim-setup`.");
    if (i.channel_id !== guild.channel_id) return privately(`The Cadesim ladder lives in <#${guild.channel_id}>. Use \`/cadesim\` there.`);

    const sub = i.data.options?.[0];
    const opts = Object.fromEntries((sub?.options || []).map((o) => [o.name, o.value]));
    switch (sub?.name) {
      case "register": return await register(i, env, opts.name ?? opts.pirate);
      case "challenge": return await challenge(i, env, opts.opponent, ctx);
      case "queue": return await queue(i, env);
      case "duel": return await report(i, env, "duel", opts, ctx);
      case "team": return await report(i, env, "team", opts, ctx);
      case "ladder": return await ladder(i, env, opts.scope || "alliance", opts.mode || "team", origin);
      case "stats": return await stats(i, env, opts.pirate ? await playerId(env, opts.pirate) : userOf(i), origin);
      case "resolve": return await resolve(i, env, opts);
    }
    return privately("I don't know that command.");
  } catch (err) {
    console.error("Ladder failed:", err);
    if (i.type === 4) return { type: 8, data: { choices: [] } };
    return privately("Something went wrong with the ladder. Try again in a moment.");
  }
}

// ---------- /cadesim-setup ----------

async function setup(i, env) {
  if (!isManager(i)) return privately("Only server managers can set up the ladder.");
  const opts = Object.fromEntries((i.data.options || []).map((o) => [o.name, o.value]));
  const weekly = opts.weekly_post === false ? 0 : 1;
  let name = null;
  try {
    name = (await api(env, `/guilds/${i.guild_id}`)).name; // shown on the website
  } catch (err) {
    console.error("Couldn't read the server name (will retry later):", err.message);
  }
  await run(env,
    `INSERT INTO guilds (guild_id, channel_id, name, setup_by, setup_at, weekly) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (guild_id) DO UPDATE SET channel_id = excluded.channel_id, name = COALESCE(excluded.name, guilds.name),
       setup_by = excluded.setup_by, setup_at = excluded.setup_at, weekly = excluded.weekly`,
    i.guild_id, opts.channel, name, userOf(i), Date.now(), weekly);
  const done = `The Cadesim ladder now lives in <#${opts.channel}>. ` +
    (weekly ? "This server's ladder will be posted there every Monday." : "The weekly ladder post is off.");
  // Discord says what I'm allowed to do in the channel they picked
  const allowed = BigInt(i.data.resolved?.channels?.[opts.channel]?.app_permissions ?? "0");
  const missing = i.data.resolved?.channels?.[opts.channel]?.app_permissions == null ? [] : NEEDED.filter(([bit]) => !(allowed & (1n << 3n)) && !(allowed & bit)).map(([, label]) => label);
  if (!missing.length) {
    try {
      await api(env, `/channels/${opts.channel}/messages`, "POST", { embeds: [welcomeCard()], allowed_mentions: { parse: [] } });
      return privately(`${done}\nI've posted how to join there. Pin it if you like.`);
    } catch (err) {
      console.error(`Couldn't post the welcome in ${opts.channel}:`, err.message);
    }
  }
  return privately(`${done}\n**But I can't work there yet.** ${missing.length ? `In that channel's settings, under Permissions, give me: **${missing.join(", ")}**.` : "Check that I can see that channel and post messages and files in it."} Then run \`/cadesim-setup\` again.`);
}

// What the bot needs in the ladder channel, in the words of Discord's own settings
const NEEDED = [[1n << 10n, "View Channel"], [1n << 11n, "Send Messages"], [1n << 14n, "Embed Links"], [1n << 15n, "Attach Files"], [1n << 16n, "Read Message History"]];

const welcomeCard = () => card({
  title: "The Cadesim Ladder is here", url: SITE, image: "welcome",
  text: "Fight in Cadesim, report the result, and climb. Every flag shares one ladder, and each flag has its own list too.",
  fields: [
    { name: "Join", value: "`/cadesim register`, or sign in at the [website](" + SITE + ")" },
    { name: "Find a fight", value: "`/cadesim queue` to look for a duel, or `/cadesim challenge` to call someone out" },
    { name: "Report it", value: "`/cadesim team` or `/cadesim duel`. The other side can confirm or dispute it, and it counts by itself after a day." },
    { name: "See the ladder", value: "`/cadesim ladder`, `/cadesim stats`, or the [website](" + SITE + ")" },
  ],
});

// ---------- /cadesim register ----------

// Joining the ladder (or changing your display name). Your Discord account is who you are;
// the display name is your choice and doesn't have to be unique.
async function register(i, env, raw) {
  const name = cleanName(raw);
  if (!name) return privately(NAME_HELP);
  const who = i.member?.user || i.user;
  const result = await savePlayer(env, { userId: who.id, username: who.username, name, home: i.guild_id, actor: who.id, via: "Discord" });
  if (result.created) {
    return message(null, { embeds: [card({ title: `Welcome aboard, ${md(name)}!`, ship: START_RATING,
      text: `<@${who.id}> joins the ladder at **${START_RATING}** (${tier(START_RATING)}), sailing for this server.\nLook for a duel with \`/cadesim queue\`, or report a battle with \`/cadesim team\` or \`/cadesim duel\`.` })] });
  }
  if (result.returned) return message(null, { embeds: [card({ text: `Welcome back, **${md(name)}**! You're on the ladder again, with your old ratings.` })] });
  const changes = [];
  if (result.before.pirate !== name) changes.push(`now goes by **${md(name)}** (was ${md(result.before.pirate)})`);
  if (result.before.home_guild !== i.guild_id) changes.push("moved to this server's ladder, keeping their ratings");
  if (!changes.length) return privately(`You're already registered here as **${md(name)}**.`);
  return message(null, { embeds: [card({ text: `<@${who.id}> ${changes.join(" and ")}.` })] });
}

/** Adds or updates a player, and logs what changed. Used by /cadesim register, the website and admins. */
export async function savePlayer(env, { userId, username, name, home, actor, via }) {
  const before = await one(env, "SELECT pirate, home_guild, retired FROM players WHERE user_id = ?", userId);
  await run(env,
    `INSERT INTO players (user_id, pirate, pirate_key, username, home_guild, registered_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET pirate = excluded.pirate, pirate_key = excluded.pirate_key,
       username = COALESCE(excluded.username, players.username), home_guild = excluded.home_guild, retired = 0`,
    userId, name, `id:${userId}`, username || null, home, Date.now());
  const by = actor || userId;
  const log = (action, detail) => logActivity(env, { actor: by, action, target: userId, guild: home, detail: `${detail}${via ? ` (${via})` : ""}` });
  if (!before) await log(by === userId ? "player.joined" : "player.registered", `as ${name}`);
  else {
    if (before.retired) await log("player.returned", `as ${name}`);
    if (before.pirate !== name) await log("player.renamed", `${before.pirate} → ${name}`);
    if (before.home_guild !== home) await logActivity(env, { actor: by, action: "player.moved", target: userId, guild: home, detail: `from server ${before.home_guild}${via ? ` (${via})` : ""}` });
  }
  return { created: !before, returned: Boolean(before?.retired), before };
}

/** The site's address, for links in DMs (remembered from the first request). */
export async function siteOrigin(env) {
  return (await one(env, "SELECT value FROM meta WHERE key = 'origin'"))?.value || "";
}

/** Players who turned on a kind of DM: "dm_challenges" or "dm_results". */
async function wantsDm(env, ids, column) {
  if (!ids.length) return [];
  return (await all(env, `SELECT user_id FROM players WHERE ${column} = 1 AND retired = 0 AND user_id IN (${marks(ids)})`, ...ids)).map((r) => r.user_id);
}

/** DMs about a challenge, to whoever asked for them. */
export async function dmChallenge(env, ids, text) {
  const origin = await siteOrigin(env);
  for (const id of await wantsDm(env, ids, "dm_challenges")) {
    await dm(env, id, { content: `${text}${origin ? `\nAnswer it in the ladder channel or on the website: <${origin}/?me#challenges>` : ""}\n-# You get these because you turned on challenge DMs on the Cadesim Ladder website.` });
  }
}

/** DMs telling players a result involving them was reported, so they can confirm or dispute. */
export async function dmResult(env, matchId, confirmers, reporterName, summary) {
  const origin = await siteOrigin(env);
  for (const id of await wantsDm(env, confirmers, "dm_results")) {
    await dm(env, id, { content: `**Match #${matchId}** was reported by ${reporterName}: ${summary}\n` +
      `It counts in ${AUTO_CONFIRM_HOURS} hours unless you dispute it.${origin ? ` Confirm or dispute: <${origin}/?me#mine-title>` : ""}\n` +
      "-# You get these because you turned on result DMs on the Cadesim Ladder website." });
  }
}

// Keeps Discord usernames current (they can change them)
function rememberUsername(env, user, ctx) {
  if (!user?.id || !user.username) return;
  const p = run(env, "UPDATE players SET username = ? WHERE user_id = ? AND (username IS NULL OR username <> ?)", user.username, user.id, user.username)
    .catch((err) => console.error("Couldn't update a username:", err.message));
  if (ctx) ctx.waitUntil(p);
}

// ---------- /cadesim-admin (server managers) ----------

async function admin(i, env, ctx) {
  if (!isManager(i)) return privately("Only server managers can manage players.");
  const sub = i.data.options?.[0];
  const opts = Object.fromEntries((sub?.options || []).map((o) => [o.name, o.value]));

  if (sub?.name === "register") {
    // Register someone else by their Discord user ID (Discord: Settings › Advanced › Developer Mode,
    // then right-click them › Copy User ID)
    const id = String(opts.discord_id || "").trim();
    if (!/^\d{17,20}$/.test(id)) return privately("That doesn't look like a Discord user ID (17 to 20 digits). With Developer Mode on, right-click the person › **Copy User ID**.");
    const name = cleanName(opts.name);
    if (!name) return privately(NAME_HELP);
    let user;
    try {
      user = await api(env, `/users/${id}`);
    } catch {
      return privately("Discord doesn't know that user ID. Check it and try again.");
    }
    if (user.bot) return privately("Bots can't be on the ladder.");
    const existing = await one(env, "SELECT home_guild, retired FROM players WHERE user_id = ?", id);
    if (existing && !existing.retired && existing.home_guild !== i.guild_id) {
      return privately(`@${md(user.username)} is already on the ladder from another server, so that server's managers manage them.`);
    }
    await savePlayer(env, { userId: id, username: user.username, name, home: i.guild_id, actor: userOf(i), via: "Discord" });
    return privately(`**${md(name)}** (@${md(user.username)}) is on the ladder, with this server as their home. They can change their display name with \`/cadesim register\` or on the website.`);
  }

  if (sub?.name === "duel") {
    // Report a duel for two other players (e.g. when they forget)
    const winner = await playerId(env, opts.winner);
    const loser = await playerId(env, opts.loser);
    if (!winner || !loser) return privately("Pick both players from the list (start typing their name).");
    if (winner === loser) return privately("The winner and loser must be different players.");
    const proof = attachmentOf(i, opts.proof);
    if (proof?.error) return privately(proof.error);
    const m = await createMatch(env, { mode: "duel", guild: i.guild_id, channel: i.channel_id, reporter: userOf(i),
      winners: [winner], losers: [loser], confirmers: [winner, loser], source: "admin", ctx });
    if (proof) ctx?.waitUntil(attachProof(env, m.id, i.channel_id, proof));
    addNote(m, "Reported by a server manager on their behalf.");
    return message(m.content, { ping: [winner, loser], embeds: m.embeds, components: m.components });
  }

  const target = await one(env, "SELECT * FROM players WHERE user_id = ? AND retired = 0", await playerId(env, opts.pirate) || "");
  if (!target) return privately("Pick a player from the list (start typing their name).");
  if (target.home_guild !== i.guild_id) {
    return privately(`**${md(target.pirate)}** belongs to another server's ladder, so that server's managers manage them.`);
  }

  if (sub?.name === "rename") {
    const name = cleanName(opts.new_name);
    if (!name) return privately(NAME_HELP);
    await run(env, "UPDATE players SET pirate = ? WHERE user_id = ?", name, target.user_id);
    await logActivity(env, { actor: userOf(i), action: "player.renamed", target: target.user_id, guild: i.guild_id, detail: `${target.pirate} → ${name} (by a manager, Discord)` });
    return privately(`**${md(target.pirate)}** is now **${md(name)}** on the ladder.`);
  }

  if (sub?.name === "remove") {
    await run(env, "UPDATE players SET retired = 1 WHERE user_id = ?", target.user_id);
    await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE status = 'open' AND challenger = ?", target.user_id);
    await logActivity(env, { actor: userOf(i), action: "player.removed", target: target.user_id, guild: i.guild_id, detail: `${target.pirate} (Discord)` });
    return privately(`**${md(target.pirate)}** is off the ladders. Their past matches stay. If they come back, \`/cadesim register\` puts them back with their old ratings.`);
  }
  return privately("I don't know that command.");
}

// Player search for every player box: by display name or Discord @username. The value is their user ID.
async function suggest(i, env) {
  const sub = i.data.options?.[0];
  const focused = (sub?.options || []).find((o) => o.focused) || (i.data.options || []).find((o) => o.focused);
  if (!focused) return [];
  const typed = String(focused.value || "").trim().replace(/^@/, "").toLowerCase().replace(/[%_]/g, "");
  const adminOnly = i.data.name === "cadesim-admin" && ["rename", "remove"].includes(sub?.name);
  if (adminOnly && !isManager(i)) return [];
  const rows = await searchPlayers(env, typed, adminOnly ? i.guild_id : null);
  return rows.map((r) => ({ name: label(r).slice(0, 100), value: r.user_id }));
}

/** Players whose display name or @username contains the text, best matches first. */
export async function searchPlayers(env, typed, homeGuild = null, limit = 25) {
  const like = `%${typed}%`;
  return all(env,
    `SELECT p.user_id, p.pirate, p.username, COALESCE(g.name, '') AS home FROM players p
     LEFT JOIN guilds g ON g.guild_id = p.home_guild
     WHERE p.retired = 0 ${homeGuild ? "AND p.home_guild = ?" : ""}
       AND (LOWER(p.pirate) LIKE ? OR LOWER(COALESCE(p.username, '')) LIKE ?)
     ORDER BY (LOWER(p.pirate) = ? OR LOWER(COALESCE(p.username, '')) = ?) DESC,
              (LOWER(p.pirate) LIKE ? OR LOWER(COALESCE(p.username, '')) LIKE ?) DESC, p.pirate
     LIMIT ${limit}`,
    ...(homeGuild ? [homeGuild] : []), like, like, typed, typed, `${typed}%`, `${typed}%`);
}

const label = (r) => `${r.pirate}${r.username ? ` (@${r.username})` : ""}${r.home ? ` · ${r.home}` : ""}`;

/**
 * The player a box refers to: normally the user ID chosen from the list. If someone typed a name
 * instead of picking, it's accepted only if exactly one player has that display name or username.
 */
export async function playerId(env, value) {
  const v = String(value || "").trim().replace(/^@/, "");
  if (!v) return null;
  if (/^\d{17,20}$/.test(v)) {
    const p = await one(env, "SELECT user_id FROM players WHERE user_id = ? AND retired = 0", v);
    if (p) return p.user_id;
  }
  const rows = await all(env,
    "SELECT user_id FROM players WHERE retired = 0 AND (LOWER(pirate) = ? OR LOWER(COALESCE(username, '')) = ?) LIMIT 2",
    v.toLowerCase(), v.toLowerCase());
  return rows.length === 1 ? rows[0].user_id : null;
}

// ---------- Screenshots ----------

/** The screenshot attached to a command, checked: { url, name, type } or { error }. */
function attachmentOf(i, id) {
  if (!id) return null;
  const a = i.data.resolved?.attachments?.[id];
  if (!a) return { error: "I couldn't read that screenshot. Try attaching it again." };
  const ext = PROOF_TYPES[(a.content_type || "").split(";")[0]];
  if (!ext) return { error: "The screenshot must be an image (PNG, JPG, WebP or GIF)." };
  if (a.size > PROOF_MAX_BYTES) return { error: "The screenshot is too big (8 MB at most)." };
  return { url: a.url, name: `match-proof.${ext}`, type: a.content_type.split(";")[0] };
}

/** Posts a screenshot for a match in its channel (a lasting copy) and remembers where it is. */
async function attachProof(env, matchId, channel, proof) {
  try {
    const res = await fetch(proof.url);
    if (!res.ok) throw new Error(`downloading the screenshot answered ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    await saveProof(env, matchId, channel, { bytes, name: proof.name, type: proof.type },
      { content: `Screenshot for **Match #${matchId}**`, allowed_mentions: { parse: [] } });
  } catch (err) {
    console.error(`Couldn't post the screenshot for match ${matchId}:`, err.message);
  }
}

/** Posts a message with the screenshot and stores the link on the match. Returns the Discord message. */
export async function saveProof(env, matchId, channel, file, payload) {
  const msg = await postWithFile(env, channel, payload, file);
  const url = msg.attachments?.[0]?.url || null;
  await run(env, "UPDATE matches SET proof_channel = ?, proof_message = ?, proof_url = ?, proof_expires = ? WHERE id = ?",
    channel, msg.id, url, url ? linkExpiry(url) : null, matchId);
  return msg;
}

// ---------- /cadesim challenge and /cadesim queue ----------

async function challenge(i, env, picked, ctx) {
  const me = userOf(i);
  const opponent = await playerId(env, picked);
  if (!opponent) return privately("Pick your opponent from the list (start typing their name or @username).");
  if (opponent === me) return privately("You can't challenge yourself.");
  const missing = await notRegistered(env, [me, opponent]);
  if (missing.length) return privately(needRegister(missing));

  const id = await openChallenge(env, { challenger: me, opponent, guild: i.guild_id, channel: i.channel_id, source: "discord", ctx });
  const msg = await challengeMessage(env, id, me, opponent);
  return message(msg.content, { ping: [opponent], embeds: msg.embeds, components: msg.components });
}

/** Records a challenge, logs it and DMs the opponent (if they want). Returns its ID. */
export async function openChallenge(env, { challenger, opponent, guild, channel, source, ctx }) {
  const id = (await run(env,
    "INSERT INTO challenges (kind, guild_id, channel_id, challenger, opponent, status, created_at, source) VALUES ('challenge', ?, ?, ?, ?, 'open', ?, ?)",
    guild, channel, challenger, opponent, Date.now(), source)).meta.last_row_id;
  const names = await pirates(env, [challenger, opponent]);
  await logActivity(env, { actor: challenger, action: "challenge.sent", target: opponent, guild, detail: `#${id} (${source === "site" ? "website" : "Discord"})` });
  const note = dmChallenge(env, [opponent], `**${md(names[challenger])}** challenged you to a Cadesim duel! It's open for ${CHALLENGE_HOURS} hours.`);
  if (ctx) ctx.waitUntil(note); else await note;
  return id;
}

/** The challenge message in the ladder channel, with Accept / Decline / Withdraw. */
export async function challengeMessage(env, id, challenger, opponent) {
  const names = await pirates(env, [challenger, opponent]);
  const r = await ratingsOf(env, "duel", [challenger, opponent]);
  const who = (id) => `**${md(names[id])}** (${r[id]}, ${tier(r[id])})`;
  return {
    content: `<@${opponent}>, you've been challenged!`,
    embeds: [card({ title: `${md(names[challenger])} challenges ${md(names[opponent])}`, colour: COLOUR.battle, ship: r[challenger],
      text: `${who(challenger)} wants a duel with ${who(opponent)}.`, small: `Open for ${CHALLENGE_HOURS} hours. You can also answer on the website.` })],
    components: [row(btn("Accept", `ch:acc:${id}`, 3), btn("Decline", `ch:dec:${id}`, 4), btn("Withdraw", `ch:wd:${id}`, 2))],
  };
}

async function queue(i, env) {
  const me = userOf(i);
  const missing = await notRegistered(env, [me]);
  if (missing.length) return privately(needRegister(missing));
  // One open post per pirate: a new one replaces the old
  await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE kind = 'queue' AND status = 'open' AND challenger = ?", me);
  const r = await one(env, "SELECT rating FROM ratings WHERE user_id = ? AND mode = 'duel'", me);
  const rating = r?.rating ?? START_RATING;
  const names = await pirates(env, [me]);
  const id = (await run(env,
    "INSERT INTO challenges (kind, guild_id, channel_id, challenger, status, created_at) VALUES ('queue', ?, ?, ?, 'open', ?)",
    i.guild_id, i.channel_id, me, Date.now())).meta.last_row_id;

  return message(null,
    { embeds: [card({ title: `${md(names[me])} is looking for a duel`, colour: COLOUR.battle, ship: rating,
      text: `Rated **${rating}** (${tier(rating)}). The first pirate on the ladder to press **Fight me** takes it.`, small: `Open for ${QUEUE_MINUTES} minutes` })],
      components: [row(btn("Fight me", `ch:acc:${id}`, 1), btn("Withdraw", `ch:wd:${id}`, 2))] });
}

async function challengeButton(i, env, action, id, extra, ctx) {
  const user = userOf(i);
  const c = await one(env, "SELECT * FROM challenges WHERE id = ?", id);
  if (!c) return privately("I can't find that challenge.");
  const life = c.kind === "queue" ? QUEUE_MINUTES * 60000 : CHALLENGE_HOURS * 3600000;

  if (c.status === "open" && Date.now() - c.created_at > life) {
    await run(env, "UPDATE challenges SET status = 'expired' WHERE id = ? AND status = 'open'", id);
    return update(c.kind === "queue" ? "This duel request has expired. Post a new one with `/cadesim queue`." : "This challenge has expired.");
  }

  if (action === "acc") {
    if (c.status !== "open") return privately("This one has already been taken or closed.");
    if (c.kind === "challenge" && user !== c.opponent) return privately(`Only <@${c.opponent}> can accept this challenge.`);
    if (c.kind === "queue" && user === c.challenger) return privately("You can't take your own duel request.");
    const missing = await notRegistered(env, [user]);
    if (missing.length) return privately(needRegister(missing));
    const taken = await run(env, "UPDATE challenges SET status = 'accepted', opponent = ? WHERE id = ? AND status = 'open'", user, id);
    if (!taken.meta.changes) return privately("Someone else just took it.");
    const names = await pirates(env, [c.challenger, user]);
    await logActivity(env, { actor: user, action: "challenge.accepted", target: c.challenger, guild: c.guild_id, detail: `#${id} (Discord)` });
    ctx?.waitUntil(dmChallenge(env, [c.challenger], `**${md(names[user])}** ${c.kind === "queue" ? "took your duel request" : "accepted your challenge"}! Fight in Cadesim, then report the result.`));
    // Let the challenger know (an edited message doesn't notify anyone)
    try {
      await api(env, `/channels/${c.channel_id}/messages`, "POST", {
        content: `<@${c.challenger}>, **${md(names[user])}** ${c.kind === "queue" ? "took your duel request" : "accepted your challenge"}!`,
        allowed_mentions: { parse: [], users: [c.challenger] },
      });
    } catch (err) {
      console.error("Couldn't notify the challenger:", err.message);
    }
    return resultButtons(c.id, c.challenger, user, names);
  }

  if (action === "dec") {
    if (c.status !== "open") return privately("This challenge is already closed.");
    if (user !== c.opponent) return privately(`Only <@${c.opponent}> can decline this challenge.`);
    await run(env, "UPDATE challenges SET status = 'declined' WHERE id = ? AND status = 'open'", id);
    await logActivity(env, { actor: user, action: "challenge.declined", target: c.challenger, guild: c.guild_id, detail: `#${id} (Discord)` });
    const names = await pirates(env, [user]);
    ctx?.waitUntil(dmChallenge(env, [c.challenger], `**${md(names[user])}** declined your challenge.`));
    return update(`<@${c.opponent}> declined the challenge from <@${c.challenger}>.`);
  }

  if (action === "wd") {
    if (c.status !== "open") return privately("This one is already closed.");
    if (user !== c.challenger && !(isManager(i) && i.guild_id === c.guild_id)) return privately(`Only <@${c.challenger}> can withdraw this.`);
    await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE id = ? AND status = 'open'", id);
    await logActivity(env, { actor: user, action: "challenge.withdrawn", target: c.opponent, guild: c.guild_id, detail: `#${id} (Discord)` });
    return update(c.kind === "queue" ? `<@${c.challenger}> is no longer looking for a duel.` : `<@${c.challenger}> withdrew the challenge.`);
  }

  if (action === "won") {
    // After the fight: one of the two players clicks who won, the other confirms as usual
    if (c.status !== "accepted") return privately("This duel's result has already been reported.");
    if (user !== c.challenger && user !== c.opponent) return privately("Only the two duelists can report this result.");
    const winner = extra;
    if (winner !== c.challenger && winner !== c.opponent) return privately("I don't know that button.");
    const loser = winner === c.challenger ? c.opponent : c.challenger;
    const claimed = await run(env, "UPDATE challenges SET status = 'reported' WHERE id = ? AND status = 'accepted'", id);
    if (!claimed.meta.changes) return privately("This duel's result has already been reported.");
    const other = user === c.challenger ? c.opponent : c.challenger;
    const m = await createMatch(env, { mode: "duel", guild: c.guild_id, channel: c.channel_id, reporter: user,
      winners: [winner], losers: [loser], confirmers: [other], source: "challenge", ctx });
    await run(env, "UPDATE challenges SET match_id = ? WHERE id = ?", m.id, id);
    return { type: 7, data: { content: m.content, embeds: m.embeds, components: m.components, allowed_mentions: { parse: [] } } };
  }
  return privately("I don't know that button.");
}

export function resultButtons(id, a, b, names) {
  return {
    type: 7,
    data: {
      content: "",
      embeds: [card({ title: `${md(names[a])} against ${md(names[b])}: it's on!`, colour: COLOUR.battle,
        text: "Fight in Cadesim, then one of you presses who won. The other one confirms." })],
      components: [row(btn(`${clip(names[a])} won`, `ch:won:${id}:${a}`, 1), btn(`${clip(names[b])} won`, `ch:won:${id}:${b}`, 1))],
      allowed_mentions: { parse: [] },
    },
  };
}

// ---------- /cadesim duel and /cadesim team ----------

async function report(i, env, mode, opts, ctx) {
  const me = userOf(i);
  const pick = async (keys) => {
    const out = [];
    for (const k of keys) {
      if (!opts[k]) continue;
      const id = await playerId(env, opts[k]);
      if (!id) return { error: `I couldn't tell who "${String(opts[k]).slice(0, 40)}" is. Pick players from the list (start typing their name or @username).` };
      out.push(id);
    }
    return out;
  };
  const mineP = mode === "duel" ? [] : await pick(["teammate1", "teammate2", "teammate3"]);
  const theirsP = await pick(mode === "duel" ? ["opponent"] : ["opponent1", "opponent2", "opponent3", "opponent4"]);
  if (mineP.error) return privately(mineP.error);
  if (theirsP.error) return privately(theirsP.error);
  const mine = [me, ...mineP];
  const theirs = theirsP;
  const everyone = [...mine, ...theirs];
  const proof = attachmentOf(i, opts.proof);
  if (proof?.error) return privately(proof.error);

  if (new Set(everyone).size !== everyone.length) return privately("Each pirate can only be in the match once (and you're already on your own team).");
  const myBots = mode === "team" ? Math.max(0, Math.min(3, Number(opts.my_bots) || 0)) : 0;
  const theirBots = mode === "team" ? Math.max(0, Math.min(3, Number(opts.their_bots) || 0)) : 0;
  if (mode === "team") {
    const a = mine.length + myBots, b = theirs.length + theirBots;
    if (a === 1 && b === 1) return privately("That's a duel. Use `/cadesim duel` for 1v1 fights.");
    if (a !== b) {
      return privately(`The teams don't match: ${a} ships vs ${b}. If Cadesim gave a team a bot for a missing player, add it with \`my_bots\` or \`their_bots\`.`);
    }
    if (a > MAX_TEAM) return privately(`Teams can have up to ${MAX_TEAM} ships each, bots included.`);
  }
  // Everyone must be registered, so they're the same pirate in every server
  const missing = await notRegistered(env, everyone);
  if (missing.length) return privately(needRegister(missing));

  const won = opts.result === "won";
  const m = await createMatch(env, { mode, guild: i.guild_id, channel: i.channel_id, reporter: me,
    winners: won ? mine : theirs, losers: won ? theirs : mine, confirmers: theirs, source: "discord", ctx,
    bots: won ? { w: myBots, l: theirBots } : { w: theirBots, l: myBots } });
  if (proof) ctx?.waitUntil(attachProof(env, m.id, i.channel_id, proof));
  if (proof) addNote(m, "The screenshot follows below.");
  return message(m.content, { ping: theirs, embeds: m.embeds, components: m.components });
}

export async function createMatch(env, { mode, guild, channel, reporter, winners, losers, confirmers, source = "discord", ctx, bots = { w: 0, l: 0 } }) {
  const id = (await run(env,
    "INSERT INTO matches (mode, guild_id, channel_id, reporter, status, reported_at, source, bots_w, bots_l) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)",
    mode, guild, channel, reporter, Date.now(), source, bots.w || 0, bots.l || 0)).meta.last_row_id;
  const everyone = [...winners, ...losers];
  await env.DB.batch(everyone.map((uid) => stmt(env,
    "INSERT INTO match_players (match_id, user_id, side, confirmer) VALUES (?, ?, ?, ?)",
    id, uid, winners.includes(uid) ? "W" : "L", confirmers.includes(uid) ? 1 : 0)));
  const names = await pirates(env, [...everyone, reporter]);
  const summary = `${plain(names, winners, bots.w)} beat ${plain(names, losers, bots.l)}`;
  await logActivity(env, { actor: reporter, action: "match.reported", match: id, guild,
    detail: `${MODE_NAME[mode]}: ${summary} (${SOURCE_NAME[source] || source})` });
  const note = dmResult(env, id, confirmers.filter((u) => u !== reporter), names[reporter] || "someone", summary);
  if (ctx) ctx.waitUntil(note); else await note;
  return {
    id,
    content: `${confirmers.map((u) => `<@${u}>`).join(", ")}, is this right?`,
    embeds: [card({ title: `${MODE_NAME[mode]} #${id}`, colour: COLOUR.battle, ship: Math.max(...Object.values(await ratingsOf(env, mode, winners))),
      text: `${list(names, winners, bots.w)}\nbeat\n${list(names, losers, bots.l)}`, small: `Counts by itself in ${AUTO_CONFIRM_HOURS} hours unless someone disputes it` })],
    components: [row(btn("Confirm", `cs:ok:${id}`, 3), btn("Dispute", `cs:no:${id}`, 4), btn("Cancel", `cs:x:${id}`, 2))],
  };
}

/** Adds a small line under a reported match's text. */
export const addNote = (m, note) => { m.embeds[0].description += `\n-# ${note}`; };

/** The card for a match whose state changed. */
export const matchCard = (match, what, text, colour) => card({ title: `${MODE_NAME[match.mode]} #${match.id} ${what}`, text, colour });
/** What a disputed match said, and what happens next. */
export const disputeText = (names, match, players, by) => `Disputed by ${by}.\nReported: ${list(names, side(players, "W"), match.bots_w)} beat ${list(names, side(players, "L"), match.bots_l)}\n` +
  `A server manager can settle it with \`/cadesim resolve match:${match.id}\`.`;

/** Current ratings by user ID; someone without one yet has the starting rating. */
async function ratingsOf(env, mode, ids) {
  const rows = await all(env, `SELECT user_id, rating FROM ratings WHERE mode = ? AND user_id IN (${marks(ids)})`, mode, ...ids);
  return Object.fromEntries(ids.map((id) => [id, rows.find((r) => r.user_id === id)?.rating ?? START_RATING]));
}

// ---------- Buttons ----------

async function button(i, env, ctx) {
  const [prefix, action, idText, extra] = String(i.data.custom_id || "").split(":");
  if (prefix === "ch") return await challengeButton(i, env, action, Number(idText), extra, ctx);
  if (prefix !== "cs") return privately("I don't know that button.");

  // Confirm / Dispute / Cancel on a reported result
  const id = Number(idText);
  const user = userOf(i);
  const match = await one(env, "SELECT * FROM matches WHERE id = ?", id);
  if (!match || match.status === "confirmed" || match.status === "cancelled") return privately(`Match #${id} is already settled.`);
  const players = await all(env, "SELECT * FROM match_players WHERE match_id = ?", id);
  const confirmers = players.filter((p) => p.confirmer).map((p) => p.user_id);
  const manager = isManager(i) && i.guild_id === match.guild_id;

  if (action === "ok") {
    if (!confirmers.includes(user) && !manager) return privately(`Only ${confirmers.map((u) => `<@${u}>`).join(", ")} can confirm this one.`);
    if (match.status === "disputed" && !manager) return privately("This result is disputed, so a server manager needs to settle it with `/cadesim resolve`.");
    if (!(await claim(env, id, ["pending", "disputed"]))) return privately(`Match #${id} is already settled.`);
    const text = await settle(env, match, players);
    await logActivity(env, { actor: user, action: match.status === "disputed" ? "match.settled" : "match.confirmed", match: id, guild: match.guild_id, detail: "Discord" });
    return update("", [matchCard(match, "confirmed", `${text}\n-# Confirmed by <@${user}>`, COLOUR.won)]);
  }
  if (action === "no") {
    if (!confirmers.includes(user)) return privately(`Only ${confirmers.map((u) => `<@${u}>`).join(", ")} can dispute this one.`);
    const changed = await run(env, "UPDATE matches SET status = 'disputed' WHERE id = ? AND status = 'pending'", id);
    if (!changed.meta.changes) return privately(`Match #${id} can't be disputed any more.`);
    await logActivity(env, { actor: user, action: "match.disputed", match: id, guild: match.guild_id, detail: "Discord" });
    const names = await pirates(env, players.map((p) => p.user_id));
    return update("", [matchCard(match, "disputed", disputeText(names, match, players, `<@${user}>`), COLOUR.lost)]);
  }
  if (action === "x") {
    if (user !== match.reporter && !manager) return privately(`Only <@${match.reporter}>, who reported it, can cancel this one.`);
    const changed = await run(env, "UPDATE matches SET status = 'cancelled', settled_at = ? WHERE id = ? AND status IN ('pending', 'disputed')", Date.now(), id);
    if (!changed.meta.changes) return privately(`Match #${id} is already settled.`);
    await logActivity(env, { actor: user, action: "match.cancelled", match: id, guild: match.guild_id, detail: "Discord" });
    return update("", [matchCard(match, "cancelled", `Cancelled by <@${user}>.`, COLOUR.quiet)]);
  }
  return privately("I don't know that button.");
}

// ---------- /cadesim resolve ----------

async function resolve(i, env, opts) {
  const match = await one(env, "SELECT * FROM matches WHERE id = ?", opts.match);
  if (!match || !["pending", "disputed"].includes(match.status)) return privately(`Match #${opts.match} isn't waiting for anything: it's already settled, or doesn't exist.`);
  if (match.guild_id !== i.guild_id) return privately(`Match #${match.id} was reported in another server, so its managers settle it there.`);
  if (!isManager(i)) return privately("Only server managers can settle results.");

  if (opts.outcome === "cancel") {
    if (!(await claim(env, match.id, ["pending", "disputed"], "cancelled"))) return privately(`Match #${match.id} is already settled.`);
    await logActivity(env, { actor: userOf(i), action: "match.cancelled", match: match.id, guild: match.guild_id, detail: "settled by a manager, Discord" });
    return message(null, { embeds: [matchCard(match, "cancelled", `Cancelled by <@${userOf(i)}>.`, COLOUR.quiet)] });
  }
  let players = await all(env, "SELECT * FROM match_players WHERE match_id = ?", match.id);
  if (!(await claim(env, match.id, ["pending", "disputed"]))) return privately(`Match #${match.id} is already settled.`);
  if (opts.outcome === "reverse") {
    await run(env, "UPDATE match_players SET side = CASE side WHEN 'W' THEN 'L' ELSE 'W' END WHERE match_id = ?", match.id);
    players = players.map((p) => ({ ...p, side: p.side === "W" ? "L" : "W" }));
  }
  const text = await settle(env, match, players);
  await logActivity(env, { actor: userOf(i), action: "match.settled", match: match.id, guild: match.guild_id,
    detail: opts.outcome === "reverse" ? "the other side won (Discord)" : "counted as reported (Discord)" });
  return message(null, { embeds: [matchCard(match, "settled", `${text}\n-# Settled by <@${userOf(i)}>`, COLOUR.won)] });
}

// ---------- Every 5 minutes ----------

// Counts results nobody confirmed within 24 hours
export async function autoConfirm(env) {
  const cutoff = Date.now() - AUTO_CONFIRM_HOURS * 3600000;
  const due = await all(env, "SELECT * FROM matches WHERE status = 'pending' AND reported_at <= ? ORDER BY id LIMIT 20", cutoff);
  const byChannel = new Map();
  for (const match of due) {
    if (!(await claim(env, match.id, ["pending"]))) continue;
    const players = await all(env, "SELECT * FROM match_players WHERE match_id = ?", match.id);
    const text = await settle(env, match, players);
    await logActivity(env, { actor: null, action: "match.counted", match: match.id, guild: match.guild_id, detail: `not disputed within ${AUTO_CONFIRM_HOURS} hours` });
    if (!byChannel.has(match.channel_id)) byChannel.set(match.channel_id, []);
    byChannel.get(match.channel_id).push(matchCard(match, "counted", text, COLOUR.won));
  }
  for (const [channel, parts] of byChannel) {
    try {
      // Up to 5 cards a message, to stay under Discord's length limit
      for (let n = 0; n < parts.length; n += 5) {
        await api(env, `/channels/${channel}/messages`, "POST", {
          ...(n ? {} : { content: `Nobody disputed ${parts.length === 1 ? "this result" : "these results"} within ${AUTO_CONFIRM_HOURS} hours, so ${parts.length === 1 ? "it counts" : "they count"}.` }),
          embeds: parts.slice(n, n + 5), allowed_mentions: { parse: [] },
        });
      }
    } catch (err) {
      console.error(`Couldn't post auto-confirmed results in ${channel}:`, err.message);
    }
  }
}

// Every Monday: each server's ladder, posted in its ladder channel
export async function weeklyPosts(env) {
  const now = new Date();
  if (now.getUTCDay() !== WEEKLY_DAY || now.getUTCHours() < WEEKLY_HOUR_UTC) return;
  const week = now.toISOString().slice(0, 10);
  const origin = (await one(env, "SELECT value FROM meta WHERE key = 'origin'"))?.value || "";
  const guilds = await all(env,
    "SELECT * FROM guilds WHERE weekly = 1 AND (last_weekly IS NULL OR last_weekly <> ?) LIMIT 10", week);

  for (const g of guilds) {
    // Marked first, so a server never gets two posts in one week even if posting fails
    await run(env, "UPDATE guilds SET last_weekly = ? WHERE guild_id = ?", week, g.guild_id);
    try {
      const embed = await weeklyCard(env, g, origin);
      if (embed) await api(env, `/channels/${g.channel_id}/messages`, "POST", { embeds: [embed], allowed_mentions: { parse: [] } });
    } catch (err) {
      console.error(`Couldn't post the weekly ladder in ${g.guild_id}:`, err.message);
    }
  }
}

async function weeklyCard(env, g, origin) {
  const since = Date.now() - 7 * 86400000;
  const topOf = (mode, limit) => all(env,
    `SELECT p.pirate, r.rating, r.wins, r.losses FROM ratings r JOIN players p ON p.user_id = r.user_id
     WHERE p.home_guild = ? AND p.retired = 0 AND r.mode = ? AND r.games > 0 ORDER BY r.rating DESC, r.games DESC LIMIT ${limit}`, g.guild_id, mode);
  const teams = await topOf("team", 5), duels = await topOf("duel", 3);
  if (!teams.length && !duels.length) return null; // nobody ranked here yet

  const climber = await one(env,
    `SELECT p.pirate, SUM(mp.after_rating - mp.before_rating) AS gain FROM match_players mp
     JOIN matches x ON x.id = mp.match_id JOIN players p ON p.user_id = mp.user_id
     WHERE x.status = 'confirmed' AND x.rated = 1 AND x.settled_at >= ? AND p.home_guild = ? AND p.retired = 0
     GROUP BY mp.user_id ORDER BY gain DESC LIMIT 1`, since, g.guild_id);
  const streak = await one(env,
    `SELECT p.pirate, r.streak, r.mode FROM ratings r JOIN players p ON p.user_id = r.user_id
     WHERE p.home_guild = ? AND p.retired = 0 AND r.streak >= 3 ORDER BY r.streak DESC LIMIT 1`, g.guild_id);
  const ours = await one(env,
    `SELECT COUNT(DISTINCT x.id) AS n FROM matches x JOIN match_players mp ON mp.match_id = x.id
     JOIN players p ON p.user_id = mp.user_id
     WHERE x.status = 'confirmed' AND x.settled_at >= ? AND p.home_guild = ?`, since, g.guild_id);
  const everyone = await one(env, "SELECT COUNT(*) AS n FROM matches WHERE status = 'confirmed' AND settled_at >= ?", since);
  const goals = (await shownGoals(env)).filter((x) => x.state === "running");

  const lines = (rows) => rows.map((r, n) => `${n + 1}. **${md(r.pirate)}** ${r.rating}, ${tier(r.rating)} (${r.wins} won, ${r.losses} lost)`).join("\n");
  const battles = (n) => `${n} battle${n === 1 ? "" : "s"}`;
  return card({
    title: `This week on ${g.name ? `${md(g.name)}'s` : "this server's"} ladder`,
    ...(origin ? { url: `${origin}/?server=${g.guild_id}` } : {}),
    ship: (teams[0] || duels[0]).rating,
    text: ours.n ? `${battles(ours.n)} with our pirates, ${everyone.n} across all flags.`
      : `A quiet week here, with ${battles(everyone.n)} across all flags. Look for a duel with \`/cadesim queue\`.`,
    fields: [
      ...(teams.length ? [{ name: "Team battles", value: lines(teams) }] : []),
      ...(duels.length ? [{ name: "Duels", value: lines(duels) }] : []),
      ...(climber && climber.gain > 0 ? [{ name: "Biggest climber", value: `**${md(climber.pirate)}** +${climber.gain}`, inline: true }] : []),
      ...(streak ? [{ name: "Longest streak", value: `**${md(streak.pirate)}**, ${streak.streak} ${streak.mode === "duel" ? "duels" : "team battles"} won in a row`, inline: true }] : []),
      ...goals.map((x) => ({ name: "Goal", value: `${x.count} of ${x.target} battles. ${x.reached ? "Unlocked" : "Unlocks"}: ${md(x.prize)}` })),
    ],
    ...(origin ? { small: "Click the title for the whole ladder" } : {}),
  });
}

// Fills in Discord usernames for players who registered before usernames were kept (a few per run)
export async function fillUsernames(env) {
  const missing = await all(env, "SELECT user_id FROM players WHERE username IS NULL LIMIT 10");
  for (const { user_id } of missing) {
    try {
      const u = await api(env, `/users/${user_id}`);
      await run(env, "UPDATE players SET username = ? WHERE user_id = ?", u.username, user_id);
    } catch (err) {
      console.error(`Couldn't read the username of ${user_id}:`, err.message);
    }
  }
}

// Fills in the names of servers set up before the website existed (a few per run)
export async function fillServerNames(env) {
  const missing = await all(env, "SELECT guild_id FROM guilds WHERE name IS NULL LIMIT 5");
  for (const { guild_id } of missing) {
    try {
      const g = await api(env, `/guilds/${guild_id}`);
      await run(env, "UPDATE guilds SET name = ? WHERE guild_id = ?", g.name, guild_id);
    } catch (err) {
      console.error(`Couldn't read the name of server ${guild_id}:`, err.message);
    }
  }
}

// Tells Discord about the commands when they change (they work in every server the bot is in)
export async function registerCommands(env) {
  const done = await one(env, "SELECT value FROM meta WHERE key = 'commands_version'");
  if (done?.value === COMMANDS_VERSION) return;
  const app = await api(env, "/applications/@me");
  await api(env, `/applications/${app.id}/commands`, "PUT", COMMANDS);
  await run(env, "INSERT INTO meta (key, value) VALUES ('commands_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", COMMANDS_VERSION);
  console.log("Registered the commands, version", COMMANDS_VERSION);
}

// ---------- Ratings ----------

// Marks a match settled, but only if nobody else did it first (two people clicking at once)
export async function claim(env, id, from, to = "confirmed") {
  const res = await run(env, `UPDATE matches SET status = ?, settled_at = ? WHERE id = ? AND status IN (${marks(from)})`, to, Date.now(), id, ...from);
  return res.meta.changes === 1;
}

// Applies a confirmed result to everyone's rating and returns the text to show
export async function settle(env, match, players) {
  const winners = side(players, "W");
  const losers = side(players, "L");
  const ids = [...winners, ...losers];
  const now = Date.now();

  const rows = await all(env, `SELECT * FROM ratings WHERE mode = ? AND user_id IN (${marks(ids)})`, match.mode, ...ids);
  const r = Object.fromEntries(ids.map((id) => [id, rows.find((x) => x.user_id === id) ||
    { user_id: id, mode: match.mode, rating: START_RATING, wins: 0, losses: 0, games: 0, streak: 0 }]));

  // No farming: only the first few games a day between the same players change ratings
  const bw = match.bots_w || 0, bl = match.bots_l || 0;
  const lineup = [...ids].sort().join(",") + (bw || bl ? `+bots${bw}:${bl}` : "");
  const day = new Date(now).toISOString().slice(0, 10);
  const today = await one(env,
    "SELECT COUNT(*) AS n FROM matches WHERE status = 'confirmed' AND rated = 1 AND mode = ? AND lineup = ? AND day = ?",
    match.mode, lineup, day);
  const rated = today.n < DAILY_RATED_LIMIT;

  // A team's strength is its average rating, a Cadesim bot counting as BOT_RATING
  const avg = (team, bots) => (team.reduce((sum, id) => sum + r[id].rating, 0) + bots * BOT_RATING) / (team.length + bots);
  const expectedWin = 1 / (1 + 10 ** ((avg(losers, bl) - avg(winners, bw)) / 400));
  const changes = {};
  for (const [list, score] of [[winners, 1], [losers, 0]]) {
    for (const id of list) {
      const s = r[id];
      const before = s.rating;
      if (rated) {
        const k = s.games < FAST_GAMES ? K_FAST : K_NORMAL;
        s.rating = Math.round(s.rating + k * (score - (score ? expectedWin : 1 - expectedWin)));
      }
      s.games += 1;
      if (score) { s.wins += 1; s.streak = s.streak > 0 ? s.streak + 1 : 1; }
      else { s.losses += 1; s.streak = s.streak < 0 ? s.streak - 1 : -1; }
      changes[id] = { before, after: s.rating };
    }
  }

  await env.DB.batch([
    ...ids.map((id) => stmt(env,
      `INSERT INTO ratings (user_id, mode, rating, wins, losses, games, streak) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, mode) DO UPDATE SET rating = excluded.rating, wins = excluded.wins,
         losses = excluded.losses, games = excluded.games, streak = excluded.streak`,
      id, match.mode, r[id].rating, r[id].wins, r[id].losses, r[id].games, r[id].streak)),
    ...ids.map((id) => stmt(env,
      "UPDATE match_players SET before_rating = ?, after_rating = ? WHERE match_id = ? AND user_id = ?",
      changes[id].before, changes[id].after, match.id, id)),
    stmt(env, "UPDATE matches SET rated = ?, day = ?, lineup = ? WHERE id = ?", rated ? 1 : 0, day, lineup, match.id),
  ]);

  const names = await pirates(env, ids);
  const lines = [`${list(names, winners, bw)} beat ${list(names, losers, bl)}`];
  if (!rated) {
    lines.push(`*Not rated: these pirates already played ${DAILY_RATED_LIMIT} rated games together today. It still counts as a win and a loss.*`);
  } else {
    for (const id of ids) {
      const { before, after } = changes[id];
      const diff = after - before;
      const rank = tier(after) !== tier(before) ? (after > before ? `, now **${tier(after)}**!` : `, now ${tier(after)}`) : "";
      lines.push(`**${md(names[id])}** ${before} → **${after}** (${diff >= 0 ? "+" : "−"}${Math.abs(diff)})${rank}`);
    }
  }
  return lines.join("\n");
}

// ---------- /cadesim ladder ----------

async function ladder(i, env, scope, mode, origin) {
  const me = userOf(i);
  const rows = await all(env,
    `SELECT p.user_id, p.pirate, r.rating, r.wins, r.losses, r.games FROM ratings r
     JOIN players p ON p.user_id = r.user_id AND p.retired = 0 ${scope === "server" ? "AND p.home_guild = ?" : ""}
     WHERE r.mode = ? AND r.games > 0 ORDER BY r.rating DESC, r.games DESC`,
    ...(scope === "server" ? [i.guild_id] : []), mode);

  const where = scope === "server" ? "this server's" : "the";
  if (!rows.length) return privately(`Nobody is on ${where} ${mode === "duel" ? "duel" : "team battle"} ladder yet. Report a result with \`/cadesim ${mode}\`.`);

  const line = (row, n) => `\`${String(n + 1).padStart(2)}\` **${md(row.pirate)}** ${row.rating}, ${tier(row.rating)} (${row.wins} won, ${row.losses} lost)` +
    (row.games < PROVISIONAL_GAMES ? " *new*" : "");
  const lines = rows.slice(0, LADDER_SIZE).map(line);
  const mine = rows.findIndex((row) => row.user_id === me);
  if (mine >= LADDER_SIZE) lines.push("…", line(rows[mine], mine));

  return message(null, {
    embeds: [{
      title: `${mode === "duel" ? "Duels" : "Team battles"}, ${scope === "server" ? "this server" : "all flags"}`,
      ...(origin ? { url: `${origin}/?mode=${mode}${scope === "server" ? `&server=${i.guild_id}` : ""}` } : {}),
      description: lines.join("\n"),
      color: COLOUR.plain,
      thumbnail: card({ ship: rows[0].rating }).thumbnail,
      footer: { text: `${rows.length} pirate${rows.length === 1 ? "" : "s"} ranked. Click the title for the whole ladder.` },
    }],
  });
}

// ---------- /cadesim stats ----------

async function stats(i, env, id, origin) {
  const me = userOf(i);
  const player = await one(env, "SELECT pirate, home_guild FROM players WHERE user_id = ? AND retired = 0", id);
  if (!player) return privately(id === me ? "You're not on the ladder yet. Join with `/cadesim register` or by signing in on the website." : "Pick a player from the list (start typing their name or @username).");
  const ratings = await all(env, "SELECT * FROM ratings WHERE user_id = ? AND games > 0", id);
  if (!ratings.length) return privately(`**${md(player.pirate)}** hasn't played a ladder match yet.`);

  const fields = [];
  for (const mode of ["team", "duel"]) {
    const s = ratings.find((x) => x.mode === mode);
    if (!s) continue;
    const allianceRank = (await one(env,
      `SELECT COUNT(*) AS n FROM ratings r JOIN players p ON p.user_id = r.user_id AND p.retired = 0
       WHERE r.mode = ? AND r.games > 0 AND r.rating > ?`, mode, s.rating)).n + 1;
    const serverRank = (await one(env,
      `SELECT COUNT(*) AS n FROM ratings r JOIN players p ON p.user_id = r.user_id AND p.home_guild = ? AND p.retired = 0
       WHERE r.mode = ? AND r.games > 0 AND r.rating > ?`, player.home_guild, mode, s.rating)).n + 1;
    const where = player.home_guild === i.guild_id ? "here" : "in their home server";
    const streak = s.streak > 1 ? `, ${s.streak} wins in a row` : s.streak < -1 ? `, ${-s.streak} losses in a row` : "";
    fields.push({
      name: mode === "duel" ? "Duels" : "Team battles",
      value: `**${s.rating}** ${tier(s.rating)}${s.games < PROVISIONAL_GAMES ? " *(provisional)*" : ""}\n` +
        `Number ${allianceRank} of all flags, number ${serverRank} ${where}\n${s.wins} won, ${s.losses} lost${streak}`,
      inline: true,
    });
  }

  if (id !== me) {
    const h2h = await one(env,
      `SELECT SUM(CASE WHEN a.side = 'W' THEN 1 ELSE 0 END) AS mine, COUNT(*) AS total
       FROM matches x JOIN match_players a ON a.match_id = x.id AND a.user_id = ?
       JOIN match_players b ON b.match_id = x.id AND b.user_id = ?
       WHERE x.status = 'confirmed' AND x.mode = 'duel'`, me, id);
    if (h2h.total) fields.push({ name: "Duels against you", value: `You ${h2h.mine}–${h2h.total - h2h.mine} them`, inline: false });
  }

  const recent = await all(env,
    `SELECT x.id, x.mode, mp.side FROM matches x JOIN match_players mp ON mp.match_id = x.id AND mp.user_id = ?
     WHERE x.status = 'confirmed' ORDER BY x.settled_at DESC, x.id DESC LIMIT 5`, id);
  if (recent.length) {
    const others = await all(env,
      `SELECT match_id, user_id, side FROM match_players WHERE match_id IN (${marks(recent)})`, ...recent.map((m) => m.id));
    const names = await pirates(env, [...new Set(others.map((o) => o.user_id))]);
    fields.push({
      name: "Recent matches",
      value: recent.map((m) => {
        const opp = others.filter((o) => o.match_id === m.id && o.side !== m.side).map((o) => o.user_id);
        return `${m.side === "W" ? "Won" : "Lost"} against ${list(names, opp)} (${MODE_NAME[m.mode].toLowerCase()} #${m.id})`;
      }).join("\n").slice(0, 1000),
      inline: false,
    });
  }

  return message(null, { embeds: [{
    title: md(player.pirate),
    ...(origin ? { url: `${origin}/?id=${id}` } : {}),
    fields,
    color: COLOUR.plain,
    thumbnail: card({ ship: (ratings.find((r) => r.mode === "team") || ratings[0]).rating }).thumbnail,
  }] });
}

// ---------- Helpers ----------

export function cleanName(raw) {
  const name = String(raw || "").trim().replace(/\s+/g, " ");
  return NAME_RULE.test(name) ? name : null;
}

export async function notRegistered(env, ids) {
  const rows = await all(env, `SELECT user_id FROM players WHERE retired = 0 AND user_id IN (${marks(ids)})`, ...ids);
  const known = new Set(rows.map((r) => r.user_id));
  return ids.filter((id) => !known.has(id));
}
const needRegister = (missing) =>
  `${missing.map((id) => `<@${id}>`).join(", ")} ${missing.length === 1 ? "needs" : "need"} to join the ladder first, with \`/cadesim register\` or by signing in on the website.`;

export async function pirates(env, ids) {
  if (!ids.length) return {};
  const rows = await all(env, `SELECT user_id, pirate FROM players WHERE user_id IN (${marks(ids)})`, ...ids);
  return Object.fromEntries(rows.map((r) => [r.user_id, r.pirate]));
}

export const side = (players, s) => players.filter((p) => p.side === s).map((p) => p.user_id);
const plain = (names, ids, bots = 0) => [...ids.map((id) => names[id] || "someone"), ...(bots > 0 ? [botsLabel(bots)] : [])].join(", ");
const SOURCE_NAME = { discord: "Discord", admin: "a manager, Discord", site: "website", "site-admin": "a manager, website", challenge: "challenge, Discord" };
/** "a Cadesim bot" / "2 Cadesim bots" */
export const botsLabel = (n) => (n > 0 ? (n === 1 ? "a Cadesim bot" : `${n} Cadesim bots`) : "");
export const list = (names, ids, bots = 0) =>
  [...ids.map((id) => `**${md(names[id] || "someone")}**`), ...(bots > 0 ? [botsLabel(bots)] : [])].join(", ");
export const md = (s) => String(s).replace(/([*_~`|\\[\]])/g, "\\$1");
const clip = (s) => (String(s).length > 30 ? String(s).slice(0, 29) + "…" : String(s));
const row = (...components) => ({ type: 1, components });
const btn = (label, custom_id, style) => ({ type: 2, style, label, custom_id });
