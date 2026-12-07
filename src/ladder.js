// The Cadesim ladder: one alliance-wide ladder shared by every server the bot is in.
// Players register once (tied to their Discord user ID, so they're the same pirate
// everywhere), report results, the other side confirms, and everyone gets an Elo rating.
// Duels and team battles are rated separately. The server a pirate registers in is
// their home server, whose own ladder lists them.

import { COMMANDS, COMMANDS_VERSION } from "./commands.js";
import { all, one, run, stmt, marks } from "./db.js";
import { api, message, privately, update, userOf, isManager } from "./discord.js";

const START_RATING = 1050; // the middle of Respected
const PROVISIONAL_GAMES = 5; // shown as provisional until this many games
const FAST_GAMES = 10; // the first games move a rating faster, so new players find their level
const K_FAST = 40;
const K_NORMAL = 24;
const DAILY_RATED_LIMIT = 3; // rated games per day between the same players (more still count as wins/losses)
const AUTO_CONFIRM_HOURS = 24; // unconfirmed results count after this long
const CHALLENGE_HOURS = 24; // a challenge can be accepted for this long
const QUEUE_MINUTES = 60; // a "looking for a duel" post stays open this long
const WEEKLY_DAY = 1; // Monday (0 = Sunday)
const WEEKLY_HOUR_UTC = 17; // the weekly post goes out from this hour (UTC)
const LADDER_SIZE = 10;

// Rank names from Puzzle Pirates' own standings
export const TIERS = [
  [1500, "Ultimate"], [1400, "Legendary"], [1300, "Grand-Master"], [1200, "Renowned"],
  [1100, "Master"], [1000, "Respected"], [900, "Distinguished"], [800, "Able"], [-Infinity, "Piddling"],
];
export const tier = (r) => TIERS.find(([min]) => r >= min)[1];
const MODE_NAME = { duel: "Duel", team: "Team battle" };
const NAME_RULE = /^[A-Za-z][A-Za-z'\- ]{1,19}$/;

// ---------- Entry point for slash commands, buttons and autocomplete ----------

// origin is the bot's own web address, used to link to the leaderboard site
export async function handle(i, env, origin) {
  if (!i.guild_id) return privately("Use the Cadesim ladder in a server, not in DMs.");
  try {
    if (i.type === 4) return { type: 8, data: { choices: await suggest(i, env) } };
    if (i.type === 3) return await button(i, env);
    if (i.type !== 2) return privately("I don't know that.");

    if (i.data.name === "cadesim-setup") return await setup(i, env);
    if (i.data.name === "cadesim-admin") return await admin(i, env);
    if (i.data.name !== "cadesim") return privately("I don't know that command.");

    const guild = await one(env, "SELECT channel_id FROM guilds WHERE guild_id = ?", i.guild_id);
    if (!guild) return privately("The ladder isn't set up in this server yet. A server manager can do it with `/cadesim-setup`.");
    if (i.channel_id !== guild.channel_id) return privately(`The Cadesim ladder lives in <#${guild.channel_id}>. Use \`/cadesim\` there.`);

    const sub = i.data.options?.[0];
    const opts = Object.fromEntries((sub?.options || []).map((o) => [o.name, o.value]));
    switch (sub?.name) {
      case "register": return await register(i, env, opts.pirate);
      case "challenge": return await challenge(i, env, opts.opponent);
      case "queue": return await queue(i, env);
      case "duel": return await report(i, env, "duel", opts);
      case "team": return await report(i, env, "team", opts);
      case "ladder": return await ladder(i, env, opts.scope || "alliance", opts.mode || "duel", origin);
      case "stats": return await stats(i, env, opts.pirate || userOf(i), origin);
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
  return privately(`✅ The Cadesim ladder now lives in <#${opts.channel}>.\n` +
    (weekly ? "This server's ladder will be posted there every Monday.\n" : "The weekly ladder post is off.\n") +
    `Make sure I can see and post in that channel. Players join with \`/cadesim register\`.`);
}

// ---------- /cadesim register ----------

async function register(i, env, raw) {
  const name = cleanName(raw);
  if (!name) return privately("Pirate names can only use letters, spaces, hyphens and apostrophes (2 to 20 characters).");
  const key = name.toLowerCase();
  const me = userOf(i);

  const taken = await one(env, "SELECT user_id FROM players WHERE pirate_key = ?", key);
  if (taken && taken.user_id !== me) {
    return privately(`**${md(name)}** is already registered by someone else. If that's really your pirate, ask an officer in their server to free the name.`);
  }
  const before = await one(env, "SELECT pirate, home_guild, retired FROM players WHERE user_id = ?", me);
  await run(env,
    `INSERT INTO players (user_id, pirate, pirate_key, home_guild, registered_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET pirate = excluded.pirate, pirate_key = excluded.pirate_key,
       home_guild = excluded.home_guild, retired = 0`,
    me, name, key, i.guild_id, Date.now());

  if (!before) {
    return message(`⚓ Welcome aboard, **${md(name)}**! You're on the alliance ladder and this server's ladder, starting at ${START_RATING} (${tier(START_RATING)}).`);
  }
  if (before.retired) return message(`⚓ Welcome back, **${md(name)}**! You're on the ladder again, with your old ratings.`);
  const changes = [];
  if (before.pirate !== name) changes.push(`now goes by **${md(name)}** (was ${md(before.pirate)})`);
  if (before.home_guild !== i.guild_id) changes.push("moved to this server's ladder, keeping their ratings");
  if (!changes.length) return privately(`You're already registered here as **${md(name)}**.`);
  return message(`⚓ <@${me}> ${changes.join(" and ")}.`);
}

// ---------- /cadesim-admin (server managers) ----------

async function admin(i, env) {
  if (!isManager(i)) return privately("Only server managers can manage pirates.");
  const sub = i.data.options?.[0];
  const opts = Object.fromEntries((sub?.options || []).map((o) => [o.name, o.value]));
  const target = await one(env, "SELECT * FROM players WHERE pirate_key = ? AND retired = 0", String(opts.pirate || "").trim().toLowerCase());
  if (!target) return privately(`There's no pirate called **${md(opts.pirate)}** on the ladder.`);
  if (target.home_guild !== i.guild_id) {
    return privately(`**${md(target.pirate)}** belongs to another server's ladder, so that server's managers manage them.`);
  }

  if (sub?.name === "rename") {
    const name = cleanName(opts.new_name);
    if (!name) return privately("Pirate names can only use letters, spaces, hyphens and apostrophes (2 to 20 characters).");
    const taken = await one(env, "SELECT user_id, home_guild FROM players WHERE pirate_key = ?", name.toLowerCase());
    if (taken && taken.user_id !== target.user_id) {
      return privately(`**${md(name)}** is already taken${taken.home_guild === i.guild_id ? ". Remove that pirate first if the name should be freed." : " by a pirate from another server."}`);
    }
    await run(env, "UPDATE players SET pirate = ?, pirate_key = ? WHERE user_id = ?", name, name.toLowerCase(), target.user_id);
    return privately(`✏️ **${md(target.pirate)}** is now **${md(name)}** on the ladder.`);
  }

  if (sub?.name === "remove") {
    // Their name is freed, but kept for the history of past matches
    await run(env, "UPDATE players SET retired = 1, pirate_key = ? WHERE user_id = ?", `~removed:${target.user_id}`, target.user_id);
    await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE status = 'open' AND challenger = ?", target.user_id);
    return privately(`🗑️ **${md(target.pirate)}** is off the ladders and the name is free. If they come back, \`/cadesim register\` puts them back with their old ratings.`);
  }
  return privately("I don't know that command.");
}

// Pirate names for /cadesim-admin, from this server's ladder
async function suggest(i, env) {
  if (i.data.name !== "cadesim-admin" || !isManager(i)) return [];
  const sub = i.data.options?.[0];
  const typed = String(sub?.options?.find((o) => o.focused)?.value || "").trim().toLowerCase();
  const rows = await all(env,
    `SELECT pirate FROM players WHERE home_guild = ? AND retired = 0 AND pirate_key LIKE ? ORDER BY pirate LIMIT 25`,
    i.guild_id, `%${typed.replace(/[%_]/g, "")}%`);
  return rows.map((r) => ({ name: r.pirate, value: r.pirate }));
}

// ---------- /cadesim challenge and /cadesim queue ----------

async function challenge(i, env, opponent) {
  const me = userOf(i);
  if (opponent === me) return privately("You can't challenge yourself.");
  if (i.data.resolved?.users?.[opponent]?.bot) return privately("Bots don't duel.");
  const missing = await notRegistered(env, [me, opponent]);
  if (missing.length) return privately(needRegister(missing));

  const names = await pirates(env, [me, opponent]);
  const id = (await run(env,
    "INSERT INTO challenges (kind, guild_id, channel_id, challenger, opponent, status, created_at) VALUES ('challenge', ?, ?, ?, ?, 'open', ?)",
    i.guild_id, i.channel_id, me, opponent, Date.now())).meta.last_row_id;

  return message(
    `⚔️ <@${me}> (**${md(names[me])}**) challenges <@${opponent}> (**${md(names[opponent])}**) to a duel!\n` +
    `<@${opponent}>, accept or decline below. The challenge is open for ${CHALLENGE_HOURS} hours.`,
    { ping: [opponent], components: [row(
      btn("Accept", `ch:acc:${id}`, 3), btn("Decline", `ch:dec:${id}`, 4), btn("Withdraw", `ch:wd:${id}`, 2))] });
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

  return message(
    `🎯 **${md(names[me])}** (${rating}, ${tier(rating)}) is looking for a duel!\n` +
    `First pirate on the ladder to click **Fight me** takes it. Open for ${QUEUE_MINUTES} minutes.`,
    { components: [row(btn("Fight me", `ch:acc:${id}`, 1), btn("Withdraw", `ch:wd:${id}`, 2))] });
}

async function challengeButton(i, env, action, id, extra) {
  const user = userOf(i);
  const c = await one(env, "SELECT * FROM challenges WHERE id = ?", id);
  if (!c) return privately("I can't find that challenge.");
  const life = c.kind === "queue" ? QUEUE_MINUTES * 60000 : CHALLENGE_HOURS * 3600000;

  if (c.status === "open" && Date.now() - c.created_at > life) {
    await run(env, "UPDATE challenges SET status = 'expired' WHERE id = ? AND status = 'open'", id);
    return update(c.kind === "queue" ? "⌛ This duel request has expired. Post a new one with `/cadesim queue`." : "⌛ This challenge has expired.");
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
    // Let the challenger know (an edited message doesn't notify anyone)
    try {
      await api(env, `/channels/${c.channel_id}/messages`, "POST", {
        content: `<@${c.challenger}>, **${md(names[user])}** ${c.kind === "queue" ? "took your duel request" : "accepted your challenge"}! ⚔️`,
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
    return update(`🏳️ <@${c.opponent}> declined the challenge from <@${c.challenger}>.`);
  }

  if (action === "wd") {
    if (c.status !== "open") return privately("This one is already closed.");
    if (user !== c.challenger && !(isManager(i) && i.guild_id === c.guild_id)) return privately(`Only <@${c.challenger}> can withdraw this.`);
    await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE id = ? AND status = 'open'", id);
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
      winners: [winner], losers: [loser], confirmers: [other] });
    await run(env, "UPDATE challenges SET match_id = ? WHERE id = ?", m.id, id);
    return { type: 7, data: { content: m.content, components: m.components, allowed_mentions: { parse: [] } } };
  }
  return privately("I don't know that button.");
}

function resultButtons(id, a, b, names) {
  return {
    type: 7,
    data: {
      content: `⚔️ **${md(names[a])}** vs **${md(names[b])}**: it's on!\nFight in Cadesim, then either of you click who won. The other one confirms.`,
      components: [row(btn(`${clip(names[a])} won`, `ch:won:${id}:${a}`, 1), btn(`${clip(names[b])} won`, `ch:won:${id}:${b}`, 1))],
      allowed_mentions: { parse: [] },
    },
  };
}

// ---------- /cadesim duel and /cadesim team ----------

async function report(i, env, mode, opts) {
  const me = userOf(i);
  const resolvedUsers = i.data.resolved?.users || {};
  let mine, theirs;
  if (mode === "duel") {
    mine = [me];
    theirs = [opts.opponent];
  } else {
    mine = [me, opts.teammate1, opts.teammate2, opts.teammate3].filter(Boolean);
    theirs = [opts.opponent1, opts.opponent2, opts.opponent3, opts.opponent4].filter(Boolean);
  }
  const everyone = [...mine, ...theirs];

  if (everyone.some((id) => resolvedUsers[id]?.bot)) return privately("Bots can't be on the ladder.");
  if (new Set(everyone).size !== everyone.length) return privately("Each pirate can only be in the match once (and you're already on your own team).");
  if (mode === "team") {
    if (mine.length === 1 && theirs.length === 1) return privately("That's a duel. Use `/cadesim duel` for 1v1 fights.");
    if (mine.length !== theirs.length) return privately(`Teams need the same number of players for a rated battle (you have ${mine.length} vs ${theirs.length}).`);
  }
  // Everyone must be registered, so they're the same pirate in every server
  const missing = await notRegistered(env, everyone);
  if (missing.length) return privately(needRegister(missing));

  const won = opts.result === "won";
  const m = await createMatch(env, { mode, guild: i.guild_id, channel: i.channel_id, reporter: me,
    winners: won ? mine : theirs, losers: won ? theirs : mine, confirmers: theirs });
  return message(m.content, { ping: theirs, components: m.components });
}

async function createMatch(env, { mode, guild, channel, reporter, winners, losers, confirmers }) {
  const id = (await run(env,
    "INSERT INTO matches (mode, guild_id, channel_id, reporter, status, reported_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    mode, guild, channel, reporter, Date.now())).meta.last_row_id;
  const everyone = [...winners, ...losers];
  await env.DB.batch(everyone.map((uid) => stmt(env,
    "INSERT INTO match_players (match_id, user_id, side, confirmer) VALUES (?, ?, ?, ?)",
    id, uid, winners.includes(uid) ? "W" : "L", confirmers.includes(uid) ? 1 : 0)));
  const names = await pirates(env, everyone);
  return {
    id,
    content: [
      `⚔️ **Match #${id}** · ${MODE_NAME[mode]}`,
      `${list(names, winners)} beat ${list(names, losers)}`,
      `${confirmers.map((u) => `<@${u}>`).join(", ")}, please confirm. It counts automatically in ${AUTO_CONFIRM_HOURS} hours.`,
    ].join("\n"),
    components: [row(btn("Confirm", `cs:ok:${id}`, 3), btn("Dispute", `cs:no:${id}`, 4), btn("Cancel", `cs:x:${id}`, 2))],
  };
}

// ---------- Buttons ----------

async function button(i, env) {
  const [prefix, action, idText, extra] = String(i.data.custom_id || "").split(":");
  if (prefix === "ch") return await challengeButton(i, env, action, Number(idText), extra);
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
    return update(`✅ **Match #${id}** · ${MODE_NAME[match.mode]} · confirmed by <@${user}>\n${text}`);
  }
  if (action === "no") {
    if (!confirmers.includes(user)) return privately(`Only ${confirmers.map((u) => `<@${u}>`).join(", ")} can dispute this one.`);
    const changed = await run(env, "UPDATE matches SET status = 'disputed' WHERE id = ? AND status = 'pending'", id);
    if (!changed.meta.changes) return privately(`Match #${id} can't be disputed any more.`);
    const names = await pirates(env, players.map((p) => p.user_id));
    return update(`⚠️ **Match #${id}** · ${MODE_NAME[match.mode]} · disputed by <@${user}>\n` +
      `Reported: ${list(names, side(players, "W"))} beat ${list(names, side(players, "L"))}\n` +
      `A server manager can settle it with \`/cadesim resolve match:${id}\`.`);
  }
  if (action === "x") {
    if (user !== match.reporter && !manager) return privately(`Only <@${match.reporter}>, who reported it, can cancel this one.`);
    const changed = await run(env, "UPDATE matches SET status = 'cancelled', settled_at = ? WHERE id = ? AND status IN ('pending', 'disputed')", Date.now(), id);
    if (!changed.meta.changes) return privately(`Match #${id} is already settled.`);
    return update(`🗑️ Match #${id} was cancelled by <@${user}>.`);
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
    return message(`🗑️ Match #${match.id} was cancelled by <@${userOf(i)}>.`);
  }
  let players = await all(env, "SELECT * FROM match_players WHERE match_id = ?", match.id);
  if (!(await claim(env, match.id, ["pending", "disputed"]))) return privately(`Match #${match.id} is already settled.`);
  if (opts.outcome === "reverse") {
    await run(env, "UPDATE match_players SET side = CASE side WHEN 'W' THEN 'L' ELSE 'W' END WHERE match_id = ?", match.id);
    players = players.map((p) => ({ ...p, side: p.side === "W" ? "L" : "W" }));
  }
  const text = await settle(env, match, players);
  return message(`⚖️ **Match #${match.id}** settled by <@${userOf(i)}>\n${text}`);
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
    if (!byChannel.has(match.channel_id)) byChannel.set(match.channel_id, []);
    byChannel.get(match.channel_id).push(`**Match #${match.id}** · ${MODE_NAME[match.mode]}\n${text}`);
  }
  for (const [channel, parts] of byChannel) {
    try {
      await api(env, `/channels/${channel}/messages`, "POST", {
        content: `⏱️ Counted automatically (not confirmed within ${AUTO_CONFIRM_HOURS} hours):\n\n${parts.join("\n\n")}`.slice(0, 2000),
        allowed_mentions: { parse: [] },
      });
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
      const content = await weeklyText(env, g, origin);
      if (content) await api(env, `/channels/${g.channel_id}/messages`, "POST", { content, allowed_mentions: { parse: [] } });
    } catch (err) {
      console.error(`Couldn't post the weekly ladder in ${g.guild_id}:`, err.message);
    }
  }
}

async function weeklyText(env, g, origin) {
  const since = Date.now() - 7 * 86400000;
  const top = await all(env,
    `SELECT p.pirate, r.rating, r.wins, r.losses FROM ratings r JOIN players p ON p.user_id = r.user_id
     WHERE p.home_guild = ? AND p.retired = 0 AND r.mode = 'duel' AND r.games > 0 ORDER BY r.rating DESC LIMIT 5`, g.guild_id);
  const teamTop = await one(env,
    `SELECT p.pirate, r.rating FROM ratings r JOIN players p ON p.user_id = r.user_id
     WHERE p.home_guild = ? AND p.retired = 0 AND r.mode = 'team' AND r.games > 0 ORDER BY r.rating DESC LIMIT 1`, g.guild_id);
  if (!top.length && !teamTop) return null; // nobody ranked here yet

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

  const medal = ["🥇", "🥈", "🥉", "4.", "5."];
  const lines = [`📜 **Weekly Cadesim log** for ${g.name ? md(g.name) : "this server"}`, ""];
  if (top.length) {
    lines.push("**Top duelists**");
    top.forEach((r, n) => lines.push(`${medal[n]} **${md(r.pirate)}** · ${r.rating} ${tier(r.rating)} · ${r.wins}–${r.losses}`));
  }
  if (teamTop) lines.push("", `🛡️ Team battle leader: **${md(teamTop.pirate)}** (${teamTop.rating}, ${tier(teamTop.rating)})`);
  lines.push("");
  if (climber && climber.gain > 0) lines.push(`📈 Biggest climber this week: **${md(climber.pirate)}** +${climber.gain}`);
  if (streak) lines.push(`🔥 Longest streak: **${md(streak.pirate)}**, ${streak.streak} ${streak.mode === "duel" ? "duels" : "team battles"} won in a row`);
  lines.push(ours.n
    ? `⚔️ ${ours.n} battle${ours.n === 1 ? "" : "s"} with our pirates this week, ${everyone.n} across the alliance`
    : `⚓ A quiet week here (${everyone.n} battle${everyone.n === 1 ? "" : "s"} across the alliance). Fancy a duel? Try \`/cadesim queue\`.`);
  if (origin) lines.push("", `🌐 Full ladder: <${origin}/?server=${g.guild_id}>`);
  return lines.join("\n").slice(0, 2000);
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
async function claim(env, id, from, to = "confirmed") {
  const res = await run(env, `UPDATE matches SET status = ?, settled_at = ? WHERE id = ? AND status IN (${marks(from)})`, to, Date.now(), id, ...from);
  return res.meta.changes === 1;
}

// Applies a confirmed result to everyone's rating and returns the text to show
async function settle(env, match, players) {
  const winners = side(players, "W");
  const losers = side(players, "L");
  const ids = [...winners, ...losers];
  const now = Date.now();

  const rows = await all(env, `SELECT * FROM ratings WHERE mode = ? AND user_id IN (${marks(ids)})`, match.mode, ...ids);
  const r = Object.fromEntries(ids.map((id) => [id, rows.find((x) => x.user_id === id) ||
    { user_id: id, mode: match.mode, rating: START_RATING, wins: 0, losses: 0, games: 0, streak: 0 }]));

  // No farming: only the first few games a day between the same players change ratings
  const lineup = [...ids].sort().join(",");
  const day = new Date(now).toISOString().slice(0, 10);
  const today = await one(env,
    "SELECT COUNT(*) AS n FROM matches WHERE status = 'confirmed' AND rated = 1 AND mode = ? AND lineup = ? AND day = ?",
    match.mode, lineup, day);
  const rated = today.n < DAILY_RATED_LIMIT;

  const avg = (list) => list.reduce((sum, id) => sum + r[id].rating, 0) / list.length;
  const expectedWin = 1 / (1 + 10 ** ((avg(losers) - avg(winners)) / 400));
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
  const lines = [`${list(names, winners)} beat ${list(names, losers)}`];
  if (!rated) {
    lines.push(`*Not rated: these pirates already played ${DAILY_RATED_LIMIT} rated games together today. It still counts as a win and a loss.*`);
  } else {
    for (const id of ids) {
      const { before, after } = changes[id];
      const diff = after - before;
      const rank = tier(after) !== tier(before) ? (after > before ? ` · ⬆️ now **${tier(after)}**` : ` · now ${tier(after)}`) : "";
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

  const where = scope === "server" ? "this server's" : "the alliance";
  if (!rows.length) return privately(`Nobody is on ${where} ${mode === "duel" ? "duel" : "team battle"} ladder yet. Report a result with \`/cadesim ${mode}\`.`);

  const line = (row, n) => `\`${String(n + 1).padStart(2)}.\` **${md(row.pirate)}** · ${row.rating} ${tier(row.rating)} · ${row.wins}–${row.losses}` +
    (row.games < PROVISIONAL_GAMES ? " · *provisional*" : "");
  const lines = rows.slice(0, LADDER_SIZE).map(line);
  const mine = rows.findIndex((row) => row.user_id === me);
  if (mine >= LADDER_SIZE) lines.push("…", line(rows[mine], mine));

  return message(null, {
    embeds: [{
      title: `🏴‍☠️ ${scope === "server" ? "Server" : "Alliance"} ladder · ${mode === "duel" ? "Duels" : "Team battles"}`,
      ...(origin ? { url: `${origin}/?mode=${mode}${scope === "server" ? `&server=${i.guild_id}` : ""}` } : {}),
      description: lines.join("\n"),
      color: scope === "server" ? 0x1f6870 : 0xa87418,
      footer: { text: `${rows.length} pirate${rows.length === 1 ? "" : "s"} ranked · click the title for the full ladder` },
    }],
  });
}

// ---------- /cadesim stats ----------

async function stats(i, env, id, origin) {
  const me = userOf(i);
  const player = await one(env, "SELECT pirate, home_guild FROM players WHERE user_id = ? AND retired = 0", id);
  if (!player) return privately(id === me ? "You're not on the ladder yet. Join with `/cadesim register`." : "That pirate isn't on the ladder.");
  const ratings = await all(env, "SELECT * FROM ratings WHERE user_id = ? AND games > 0", id);
  if (!ratings.length) return privately(`**${md(player.pirate)}** hasn't played a ladder match yet.`);

  const fields = [];
  for (const mode of ["duel", "team"]) {
    const s = ratings.find((x) => x.mode === mode);
    if (!s) continue;
    const allianceRank = (await one(env,
      `SELECT COUNT(*) AS n FROM ratings r JOIN players p ON p.user_id = r.user_id AND p.retired = 0
       WHERE r.mode = ? AND r.games > 0 AND r.rating > ?`, mode, s.rating)).n + 1;
    const serverRank = (await one(env,
      `SELECT COUNT(*) AS n FROM ratings r JOIN players p ON p.user_id = r.user_id AND p.home_guild = ? AND p.retired = 0
       WHERE r.mode = ? AND r.games > 0 AND r.rating > ?`, player.home_guild, mode, s.rating)).n + 1;
    const where = player.home_guild === i.guild_id ? "here" : "in their home server";
    const streak = s.streak > 1 ? ` · 🔥 ${s.streak} wins in a row` : s.streak < -1 ? ` · ${-s.streak} losses in a row` : "";
    fields.push({
      name: mode === "duel" ? "Duels" : "Team battles",
      value: `**${s.rating}** ${tier(s.rating)}${s.games < PROVISIONAL_GAMES ? " *(provisional)*" : ""}\n` +
        `#${allianceRank} in the alliance · #${serverRank} ${where}\n${s.wins} won, ${s.losses} lost${streak}`,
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
        return `${m.side === "W" ? "✅" : "❌"} #${m.id} ${MODE_NAME[m.mode]} vs ${list(names, opp)}`;
      }).join("\n").slice(0, 1000),
      inline: false,
    });
  }

  return message(null, { embeds: [{
    title: `⚓ ${player.pirate}`,
    ...(origin ? { url: `${origin}/?pirate=${encodeURIComponent(player.pirate)}` } : {}),
    fields,
    color: 0x1f6870,
  }] });
}

// ---------- Helpers ----------

function cleanName(raw) {
  const pirate = String(raw || "").trim().replace(/\s+/g, " ");
  if (!NAME_RULE.test(pirate)) return null;
  return pirate.charAt(0).toUpperCase() + pirate.slice(1); // Puzzle Pirates names start with a capital letter
}

async function notRegistered(env, ids) {
  const rows = await all(env, `SELECT user_id FROM players WHERE retired = 0 AND user_id IN (${marks(ids)})`, ...ids);
  const known = new Set(rows.map((r) => r.user_id));
  return ids.filter((id) => !known.has(id));
}
const needRegister = (missing) =>
  `${missing.map((id) => `<@${id}>`).join(", ")} ${missing.length === 1 ? "needs" : "need"} to join the ladder first with \`/cadesim register\`.`;

async function pirates(env, ids) {
  if (!ids.length) return {};
  const rows = await all(env, `SELECT user_id, pirate FROM players WHERE user_id IN (${marks(ids)})`, ...ids);
  return Object.fromEntries(rows.map((r) => [r.user_id, r.pirate]));
}

const side = (players, s) => players.filter((p) => p.side === s).map((p) => p.user_id);
const list = (names, ids) => ids.map((id) => `**${md(names[id] || "someone")}**`).join(", ");
const md = (s) => String(s).replace(/([*_~`|\\[\]])/g, "\\$1");
const clip = (s) => (String(s).length > 30 ? String(s).slice(0, 29) + "…" : String(s));
const row = (...components) => ({ type: 1, components });
const btn = (label, custom_id, style) => ({ type: 2, style, label, custom_id });
