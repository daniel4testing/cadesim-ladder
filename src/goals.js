// Goals: a server manager sets a number of games to play between two dates, and a prize. Every
// server's games count together, and reaching the number unlocks the prize for the top of the ladder.
// A goal belongs to the server it was set for: only that server's managers can change or remove it.

import { all, one, run, marks, logActivity } from "./db.js";
import { AUTO_CONFIRM_HOURS } from "./ladder.js";

const DAY = 86400000;
const GAME_ZONE = "America/Los_Angeles"; // dates are in game time, the clock players see in Puzzle Pirates
// The last day's results can still be confirmed for this long. A function, because ladder.js and this file import each other.
const settleHours = () => AUTO_CONFIRM_HOURS + 1;
const SHOWN_AFTER = 14 * DAY; // a finished goal stays on the ladder this long
const MAX_OPEN = 3; // goals running or coming up at once, per server
export const GOAL_GAMES = ["any", "duel", "team"];

/** Midnight in game time at the start of a day ("2027-01-01"), or null if that isn't a real date. */
export function gameMidnight(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  if (!m) return null;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (new Date(utc).toISOString().slice(0, 10) !== m[0]) return null;
  // The offset at that midnight: 8 hours in winter, 7 in summer
  for (const hours of [8, 7]) {
    const t = utc + hours * 3600000;
    if (gameDate(t) === m[0] && gameDate(t - 1) !== m[0]) return t;
  }
  return null;
}
/** The day it is in game time: "2027-01-01". */
export const gameDate = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: GAME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);

/**
 * Games that count: confirmed, and reported between the two dates. Games past the daily limit
 * between the same players (matches.rated = 0) don't count, so nobody can farm a goal.
 */
async function progress(env, g) {
  const r = await one(env,
    `SELECT COUNT(*) AS n FROM matches x
     WHERE x.status = 'confirmed' AND x.rated = 1 AND x.reported_at >= ? AND x.reported_at < ? ${g.games === "any" ? "" : "AND x.mode = ?"}`,
    g.starts_at, g.ends_at, ...(g.games === "any" ? [] : [g.games]));
  return r.n;
}

/** Who tops the ladder, counting only results reported before a moment. */
async function leader(env, g, before) {
  return one(env,
    `SELECT user_id, pirate FROM (
       SELECT p.user_id, p.pirate, mp.after_rating AS rating, COUNT(*) OVER (PARTITION BY p.user_id) AS games,
              ROW_NUMBER() OVER (PARTITION BY p.user_id ORDER BY x.settled_at DESC, x.id DESC) AS n
       FROM match_players mp JOIN matches x ON x.id = mp.match_id JOIN players p ON p.user_id = mp.user_id
       WHERE x.status = 'confirmed' AND x.mode = ? AND x.reported_at < ? AND p.retired = 0
         AND mp.after_rating IS NOT NULL)
     WHERE n = 1 ORDER BY rating DESC, games DESC LIMIT 1`, g.ladder, before);
}

async function describe(env, g) {
  const now = Date.now();
  const closed = g.closed_at != null;
  const count = closed ? g.final_count : now < g.starts_at ? 0 : await progress(env, g);
  const top = closed
    ? (g.winner ? await one(env, "SELECT user_id, pirate FROM players WHERE user_id = ?", g.winner) : null)
    : now < g.starts_at ? null : await leader(env, g, g.ends_at);
  return {
    id: g.id, server: g.guild_id, serverName: g.server || "A flag server", prize: g.prize, target: g.target, games: g.games, ladder: g.ladder,
    start: gameDate(g.starts_at), end: gameDate(g.ends_at - 1), startsAt: g.starts_at, endsAt: g.ends_at,
    count, reached: count >= g.target,
    // soon, running, counting (over, but the last results can still be confirmed) or over
    state: closed ? "over" : now < g.starts_at ? "soon" : now < g.ends_at ? "running" : "counting",
    // Once it's over, the winner. Before that, whoever is on top now.
    top: top ? { id: top.user_id, pirate: top.pirate } : null,
  };
}

const SELECT = "SELECT o.*, g.name AS server FROM goals o LEFT JOIN guilds g ON g.guild_id = o.guild_id WHERE o.removed = 0";

/** The goals the ladder shows: coming up, running, and over in the last two weeks. */
export async function shownGoals(env) {
  const rows = await all(env, `${SELECT} AND o.ends_at > ? ORDER BY o.starts_at, o.id LIMIT 12`, Date.now() - SHOWN_AFTER);
  return Promise.all(rows.map((g) => describe(env, g)));
}

/** Goals in the servers someone manages, newest first. */
export async function managedGoals(env, managers) {
  if (!managers.length) return [];
  const rows = await all(env, `${SELECT} AND o.guild_id IN (${marks(managers)}) ORDER BY o.starts_at DESC, o.id DESC LIMIT 20`, ...managers);
  return Promise.all(rows.map((g) => describe(env, g)));
}

/** Creates a goal, or changes one (id). Returns { error } or { id }. */
export async function saveGoal(env, session, body, id = null) {
  const old = id ? await one(env, "SELECT * FROM goals WHERE id = ? AND removed = 0", id) : null;
  if (id && !old) return { error: "I can't find that goal.", status: 404 };
  const guild = old ? old.guild_id : String(body.server || "");
  if (!session.managers.includes(guild)) return { error: "You can only set goals for a server you manage.", status: 403 };
  if (old?.closed_at != null) return { error: "That goal is over, so it can't be changed.", status: 409 };

  const prize = String(body.prize || "").trim().replace(/\s+/g, " ");
  if (prize.length < 2 || prize.length > 80) return { error: "Say what the prize is (2 to 80 characters)." };
  const target = Number(body.target);
  if (!Number.isInteger(target) || target < 1 || target > 10000) return { error: "The number of games must be between 1 and 10,000." };
  const games = String(body.games || "any");
  if (!GOAL_GAMES.includes(games)) return { error: "Pick which games count." };
  const ladder = body.ladder === "duel" ? "duel" : "team";
  const starts = gameMidnight(body.start);
  const ends = gameMidnight(body.end) == null ? null : gameMidnight(nextDay(body.end)); // the last day counts in full
  if (starts == null || ends == null) return { error: "Pick the first and last day." };
  if (ends <= starts) return { error: "The last day can't be before the first." };
  if (ends - starts > 367 * DAY) return { error: "A goal can last up to a year." };
  if (ends <= Date.now()) return { error: "The last day is already over." };

  if (old) {
    await run(env, "UPDATE goals SET prize = ?, target = ?, games = ?, ladder = ?, starts_at = ?, ends_at = ? WHERE id = ? AND closed_at IS NULL",
      prize, target, games, ladder, starts, ends, id);
  } else {
    const open = await one(env, "SELECT COUNT(*) AS n FROM goals WHERE guild_id = ? AND removed = 0 AND closed_at IS NULL", guild);
    if (open.n >= MAX_OPEN) return { error: `A server can have up to ${MAX_OPEN} goals at once. Remove one first.`, status: 409 };
    id = (await run(env,
      "INSERT INTO goals (guild_id, prize, target, games, ladder, starts_at, ends_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      guild, prize, target, games, ladder, starts, ends, session.uid, Date.now())).meta.last_row_id;
  }
  await logActivity(env, { actor: session.uid, action: old ? "goal.changed" : "goal.created", guild,
    detail: `${target} games, ${body.start} to ${body.end}, prize: ${prize}` });
  return { id };
}

export async function removeGoal(env, session, id) {
  const g = await one(env, "SELECT * FROM goals WHERE id = ? AND removed = 0", id);
  if (!g) return { error: "I can't find that goal.", status: 404 };
  if (!session.managers.includes(g.guild_id)) return { error: "You can only remove goals from a server you manage.", status: 403 };
  await run(env, "UPDATE goals SET removed = 1 WHERE id = ?", id);
  await logActivity(env, { actor: session.uid, action: "goal.removed", guild: g.guild_id, detail: `${g.target} games, prize: ${g.prize}` });
  return { id };
}

/** Every 5 minutes: finished goals keep their final count and winner, whatever happens on the ladder later. */
export async function closeGoals(env) {
  const now = Date.now();
  for (const g of await all(env, "SELECT * FROM goals WHERE removed = 0 AND closed_at IS NULL AND ends_at <= ? LIMIT 10", now - settleHours() * 3600000)) {
    const count = await progress(env, g);
    const top = count >= g.target ? await leader(env, g, g.ends_at) : null;
    await run(env, "UPDATE goals SET closed_at = ?, final_count = ?, winner = ? WHERE id = ? AND closed_at IS NULL", now, count, top?.user_id ?? null, g.id);
  }
}
