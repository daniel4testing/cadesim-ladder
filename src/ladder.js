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
const LADDER_SIZE = 10;

// Rank names from Puzzle Pirates' own standings
export const TIERS = [
  [1500, "Ultimate"], [1400, "Legendary"], [1300, "Grand-Master"], [1200, "Renowned"],
  [1100, "Master"], [1000, "Respected"], [900, "Distinguished"], [800, "Able"], [-Infinity, "Piddling"],
];
export const tier = (r) => TIERS.find(([min]) => r >= min)[1];
const MODE_NAME = { duel: "Duel", team: "Team battle" };

// ---------- Entry point for slash commands and buttons ----------

// origin is the bot's own web address, used to link to the leaderboard site
export async function handle(i, env, origin) {
  if (!i.guild_id) return privately("Use the Cadesim ladder in a server, not in DMs.");
  try {
    if (i.type === 3) return await button(i, env);
    if (i.type !== 2) return privately("I don't know that.");

    if (i.data.name === "cadesim-setup") return await setup(i, env);
    if (i.data.name !== "cadesim") return privately("I don't know that command.");

    const guild = await one(env, "SELECT channel_id FROM guilds WHERE guild_id = ?", i.guild_id);
    if (!guild) return privately("The ladder isn't set up in this server yet. A server manager can do it with `/cadesim-setup`.");
    if (i.channel_id !== guild.channel_id) return privately(`The Cadesim ladder lives in <#${guild.channel_id}>. Use \`/cadesim\` there.`);

    const sub = i.data.options?.[0];
    const opts = Object.fromEntries((sub?.options || []).map((o) => [o.name, o.value]));

    switch (sub?.name) {
      case "register": return await register(i, env, opts.pirate);
      case "duel": return await report(i, env, "duel", opts);
      case "team": return await report(i, env, "team", opts);
      case "ladder": return await ladder(i, env, opts.scope || "alliance", opts.mode || "duel", origin);
      case "stats": return await stats(i, env, opts.pirate || userOf(i));
      case "resolve": return await resolve(i, env, opts);
    }
    return privately("I don't know that command.");
  } catch (err) {
    console.error("Ladder failed:", err);
    return privately("Something went wrong with the ladder. Try again in a moment.");
  }
}

// ---------- /cadesim-setup ----------

async function setup(i, env) {
  if (!isManager(i)) return privately("Only server managers can set up the ladder.");
  const channel = i.data.options?.find((o) => o.name === "channel")?.value;
  let name = null;
  try {
    name = (await api(env, `/guilds/${i.guild_id}`)).name; // shown on the website
  } catch (err) {
    console.error("Couldn't read the server name (will retry later):", err.message);
  }
  await run(env,
    `INSERT INTO guilds (guild_id, channel_id, name, setup_by, setup_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (guild_id) DO UPDATE SET channel_id = excluded.channel_id, name = COALESCE(excluded.name, guilds.name),
       setup_by = excluded.setup_by, setup_at = excluded.setup_at`,
    i.guild_id, channel, name, userOf(i), Date.now());
  return privately(`✅ The Cadesim ladder now lives in <#${channel}>.\n` +
    `Make sure I can see and post in that channel. Players join with \`/cadesim register\`.`);
}

// ---------- /cadesim register ----------

async function register(i, env, raw) {
  const pirate = String(raw || "").trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z][A-Za-z'\- ]{1,19}$/.test(pirate)) {
    return privately("Pirate names can only use letters, spaces, hyphens and apostrophes (2 to 20 characters).");
  }
  // Puzzle Pirates names start with a capital letter
  const name = pirate.charAt(0).toUpperCase() + pirate.slice(1);
  const key = name.toLowerCase();
  const me = userOf(i);

  const taken = await one(env, "SELECT user_id FROM players WHERE pirate_key = ?", key);
  if (taken && taken.user_id !== me) {
    return privately(`**${md(name)}** is already registered by someone else. If that's really your pirate, ask an officer to sort it out.`);
  }
  const before = await one(env, "SELECT pirate, home_guild FROM players WHERE user_id = ?", me);
  await run(env,
    `INSERT INTO players (user_id, pirate, pirate_key, home_guild, registered_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET pirate = excluded.pirate, pirate_key = excluded.pirate_key, home_guild = excluded.home_guild`,
    me, name, key, i.guild_id, Date.now());

  if (!before) {
    return message(`⚓ Welcome aboard, **${md(name)}**! You're on the alliance ladder and this server's ladder, starting at ${START_RATING} (${tier(START_RATING)}).`);
  }
  const changes = [];
  if (before.pirate !== name) changes.push(`now goes by **${md(name)}** (was ${md(before.pirate)})`);
  if (before.home_guild !== i.guild_id) changes.push("moved to this server's ladder, keeping their ratings");
  if (!changes.length) return privately(`You're already registered here as **${md(name)}**.`);
  return message(`⚓ <@${me}> ${changes.join(" and ")}.`);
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
  const registered = await all(env, `SELECT user_id FROM players WHERE user_id IN (${marks(everyone)})`, ...everyone);
  const known = new Set(registered.map((r) => r.user_id));
  const missing = everyone.filter((id) => !known.has(id));
  if (missing.length) {
    return privately(`${missing.map((id) => `<@${id}>`).join(", ")} ${missing.length === 1 ? "needs" : "need"} to join the ladder first with \`/cadesim register\`.`);
  }
  const won = opts.result === "won";
  const winners = won ? mine : theirs;
  const losers = won ? theirs : mine;
  const inserted = await run(env,
    "INSERT INTO matches (mode, guild_id, channel_id, reporter, status, reported_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    mode, i.guild_id, i.channel_id, me, Date.now());
  const id = inserted.meta.last_row_id;
  await env.DB.batch(everyone.map((uid) => stmt(env,
    "INSERT INTO match_players (match_id, user_id, side, confirmer) VALUES (?, ?, ?, ?)",
    id, uid, winners.includes(uid) ? "W" : "L", theirs.includes(uid) ? 1 : 0)));

  const names = await pirates(env, everyone);
  return message([
    `⚔️ **Match #${id}** · ${MODE_NAME[mode]}`,
    `${list(names, winners)} beat ${list(names, losers)}`,
    `${theirs.map((u) => `<@${u}>`).join(", ")}, please confirm. It counts automatically in ${AUTO_CONFIRM_HOURS} hours.`,
  ].join("\n"), { ping: theirs, components: [buttons(id)] });
}

// ---------- Confirm / Dispute / Cancel buttons ----------

async function button(i, env) {
  const [prefix, action, idText] = String(i.data.custom_id || "").split(":");
  if (prefix !== "cs") return privately("I don't know that button.");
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

// ---------- Every 5 minutes: count results nobody confirmed ----------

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
  const rows = scope === "server"
    ? await all(env,
      `SELECT p.user_id, p.pirate, r.rating, r.wins, r.losses, r.games FROM ratings r
       JOIN players p ON p.user_id = r.user_id AND p.home_guild = ?
       WHERE r.mode = ? AND r.games > 0 ORDER BY r.rating DESC, r.games DESC`, i.guild_id, mode)
    : await all(env,
      `SELECT p.user_id, p.pirate, r.rating, r.wins, r.losses, r.games FROM ratings r
       JOIN players p ON p.user_id = r.user_id
       WHERE r.mode = ? AND r.games > 0 ORDER BY r.rating DESC, r.games DESC`, mode);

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

async function stats(i, env, id) {
  const me = userOf(i);
  const player = await one(env, "SELECT pirate, home_guild FROM players WHERE user_id = ?", id);
  if (!player) return privately(id === me ? "You're not on the ladder yet. Join with `/cadesim register`." : "That pirate isn't on the ladder yet.");
  const ratings = await all(env, "SELECT * FROM ratings WHERE user_id = ? AND games > 0", id);
  if (!ratings.length) return privately(`**${md(player.pirate)}** hasn't played a ladder match yet.`);

  const fields = [];
  for (const mode of ["duel", "team"]) {
    const s = ratings.find((x) => x.mode === mode);
    if (!s) continue;
    const allianceRank = (await one(env, "SELECT COUNT(*) AS n FROM ratings WHERE mode = ? AND games > 0 AND rating > ?", mode, s.rating)).n + 1;
    const serverRank = (await one(env,
      `SELECT COUNT(*) AS n FROM ratings r JOIN players p ON p.user_id = r.user_id AND p.home_guild = ?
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

  return message(null, { embeds: [{ title: `⚓ ${player.pirate}`, fields, color: 0x1f6870 }] });
}

// ---------- Helpers ----------

async function pirates(env, ids) {
  if (!ids.length) return {};
  const rows = await all(env, `SELECT user_id, pirate FROM players WHERE user_id IN (${marks(ids)})`, ...ids);
  return Object.fromEntries(rows.map((r) => [r.user_id, r.pirate]));
}

const side = (players, s) => players.filter((p) => p.side === s).map((p) => p.user_id);
const list = (names, ids) => ids.map((id) => `**${md(names[id] || "someone")}**`).join(", ");
const md = (s) => String(s).replace(/([*_~`|\\[\]])/g, "\\$1");

function buttons(id) {
  return {
    type: 1,
    components: [
      { type: 2, style: 3, label: "Confirm", custom_id: `cs:ok:${id}` },
      { type: 2, style: 4, label: "Dispute", custom_id: `cs:no:${id}` },
      { type: 2, style: 2, label: "Cancel", custom_id: `cs:x:${id}` },
    ],
  };
}
