// Data for the leaderboard website (public/index.html): /api/ladder and /api/pirate

import { all, one } from "./db.js";
import { TIERS, tier } from "./ladder.js";
import { shownGoals } from "./goals.js";

const PROVISIONAL_GAMES = 5;
const START_RATING = 1050;
const MAX_ROWS = 500;
const RECENT = 12;
const HISTORY = 60;

const tiers = () => TIERS.map(([min, name]) => ({ min: Number.isFinite(min) ? min : null, name }));

/** Every server's name, oldest on the ladder first: a flag's place here gives it its colour. */
const flagNames = async (env) => (await all(env, "SELECT COALESCE(name, '') AS name FROM guilds ORDER BY rowid")).map((g) => g.name);

export async function ladderData(env, mode, server) {
  const servers = await all(env,
    `SELECT g.guild_id AS id, COALESCE(g.name, 'A flag server') AS name, COUNT(r.user_id) AS players
     FROM guilds g
     LEFT JOIN players p ON p.home_guild = g.guild_id AND p.retired = 0
     LEFT JOIN ratings r ON r.user_id = p.user_id AND r.mode = ? AND r.games > 0
     GROUP BY g.guild_id ORDER BY g.name`, mode);
  const current = server ? servers.find((s) => s.id === server) || null : null;
  if (server && !current) server = ""; // unknown server: show the alliance

  const rows = await all(env,
    `SELECT p.user_id, p.pirate, p.username, COALESCE(g.name, '') AS home, r.rating, r.wins, r.losses, r.games, r.streak
     FROM ratings r
     JOIN players p ON p.user_id = r.user_id AND p.retired = 0
     LEFT JOIN guilds g ON g.guild_id = p.home_guild
     WHERE r.mode = ? AND r.games > 0 ${server ? "AND p.home_guild = ?" : ""}
     ORDER BY r.rating DESC, r.games DESC LIMIT ${MAX_ROWS}`, mode, ...(server ? [server] : []));

  const matches = await all(env,
    `SELECT x.id, x.settled_at AS at, x.rated, x.proof_message, x.bots_w, x.bots_l FROM matches x
     WHERE x.status = 'confirmed' AND x.mode = ?
     ${server ? `AND EXISTS (SELECT 1 FROM match_players mp JOIN players p ON p.user_id = mp.user_id
                             WHERE mp.match_id = x.id AND p.home_guild = ?)` : ""}
     ORDER BY x.settled_at DESC, x.id DESC LIMIT ${RECENT}`, mode, ...(server ? [server] : []));
  const sides = await sidesOf(env, matches.map((m) => m.id));
  const side = (m, s) => sides.filter((x) => x.match_id === m.id && x.side === s)
    .map((x) => ({ id: x.user_id, pirate: x.pirate, home: x.home, rating: x.after_rating, change: m.rated ? x.after_rating - x.before_rating : null, linked: !x.retired }));

  return {
    mode,
    server: current,
    servers,
    rows: rows.map((r) => ({
      id: r.user_id,
      pirate: r.pirate,
      username: r.username,
      home: r.home,
      rating: r.rating,
      tier: tier(r.rating),
      wins: r.wins,
      losses: r.losses,
      streak: r.streak,
      provisional: r.games < PROVISIONAL_GAMES,
    })),
    recent: matches.map((m) => ({ id: m.id, at: m.at, rated: Boolean(m.rated), proof: Boolean(m.proof_message), winners: side(m, "W"), losers: side(m, "L"), botsW: m.bots_w || 0, botsL: m.bots_l || 0 })),
    tiers: tiers(),
    goals: await shownGoals(env),
    flags: await flagNames(env),
    updated: new Date().toISOString(),
  };
}

// Everything the pirate page shows. Returns null if there's no such pirate.
export async function pirateData(env, { id, name }) {
  const p = await one(env,
    `SELECT p.user_id, p.pirate, p.username, p.home_guild, COALESCE(g.name, '') AS home FROM players p
     LEFT JOIN guilds g ON g.guild_id = p.home_guild
     WHERE p.retired = 0 AND ${id ? "p.user_id = ?" : "LOWER(p.pirate) = ?"} ORDER BY p.registered_at LIMIT 1`, id || name.toLowerCase());
  if (!p) return null;

  const ratings = {};
  for (const r of await all(env, "SELECT * FROM ratings WHERE user_id = ? AND games > 0", p.user_id)) {
    const better = (sql, ...args) => one(env,
      `SELECT COUNT(*) AS n FROM ratings r JOIN players q ON q.user_id = r.user_id AND q.retired = 0 ${sql}
       WHERE r.mode = ? AND r.games > 0 AND r.rating > ?`, ...args, r.mode, r.rating);
    ratings[r.mode] = {
      rating: r.rating, tier: tier(r.rating), wins: r.wins, losses: r.losses, streak: r.streak,
      provisional: r.games < PROVISIONAL_GAMES,
      allianceRank: (await better("")).n + 1,
      serverRank: (await better("AND q.home_guild = ?", p.home_guild)).n + 1,
    };
  }

  // Their matches, newest first
  const mine = await all(env,
    `SELECT x.id, x.mode, x.settled_at AS at, x.rated, x.proof_message, x.bots_w, x.bots_l, mp.side, mp.before_rating, mp.after_rating
     FROM matches x JOIN match_players mp ON mp.match_id = x.id AND mp.user_id = ?
     WHERE x.status = 'confirmed' ORDER BY x.settled_at DESC, x.id DESC`, p.user_id);
  const recentIds = mine.slice(0, HISTORY).map((m) => m.id);
  const sides = await sidesOf(env, recentIds);
  const others = (m, same) => sides.filter((s) => s.match_id === m.id && s.user_id !== p.user_id && (s.side === m.side) === same);
  const avg = (list) => (list.length ? Math.round(list.reduce((a, s) => a + (s.before_rating ?? START_RATING), 0) / list.length) : null);

  const matches = mine.slice(0, HISTORY).map((m) => {
    const opp = others(m, false);
    return {
      id: m.id, at: m.at, mode: m.mode, won: m.side === "W", rated: Boolean(m.rated), proof: Boolean(m.proof_message),
      // Cadesim bots on this player's team, and on the other team
      botsWith: (m.side === "W" ? m.bots_w : m.bots_l) || 0, botsAgainst: (m.side === "W" ? m.bots_l : m.bots_w) || 0,
      change: m.rated ? m.after_rating - m.before_rating : null, after: m.after_rating,
      teammates: others(m, true).map(link), opponents: opp.map(link), opponentRating: avg(opp),
    };
  });

  // Rating over time, oldest first, starting from where they began
  const history = {};
  for (const mode of ["duel", "team"]) {
    const list = mine.filter((m) => m.mode === mode).reverse();
    if (!list.length) continue;
    history[mode] = [{ at: list[0].at - 1, rating: list[0].before_rating ?? START_RATING },
      ...list.map((m) => ({ at: m.at, rating: m.after_rating }))];
  }

  const bestWins = matches.filter((m) => m.won && m.opponentRating !== null)
    .sort((a, b) => b.opponentRating - a.opponentRating).slice(0, 3);

  // Most frequent duel opponent, with the head-to-head record
  const rival = await one(env,
    `SELECT q.user_id, q.pirate, q.retired, COUNT(*) AS games, SUM(CASE WHEN a.side = 'W' THEN 1 ELSE 0 END) AS wins
     FROM matches x
     JOIN match_players a ON a.match_id = x.id AND a.user_id = ?
     JOIN match_players b ON b.match_id = x.id AND b.user_id <> a.user_id
     JOIN players q ON q.user_id = b.user_id
     WHERE x.status = 'confirmed' AND x.mode = 'duel'
     GROUP BY b.user_id ORDER BY games DESC, wins DESC LIMIT 1`, p.user_id);

  return {
    id: p.user_id,
    pirate: p.pirate,
    username: p.username,
    home: p.home,
    homeId: p.home_guild,
    ratings,
    history,
    matches,
    bestWins,
    rival: rival ? { id: rival.user_id, pirate: rival.pirate, linked: !rival.retired, wins: rival.wins, losses: rival.games - rival.wins } : null,
    tiers: tiers(),
    flags: await flagNames(env),
    updated: new Date().toISOString(),
  };
}

const link = (s) => ({ id: s.user_id, pirate: s.pirate, linked: !s.retired });

async function sidesOf(env, ids) {
  if (!ids.length) return [];
  return all(env,
    `SELECT mp.match_id, mp.user_id, mp.side, mp.before_rating, mp.after_rating, p.pirate, p.retired, COALESCE(g.name, '') AS home
     FROM match_players mp JOIN players p ON p.user_id = mp.user_id LEFT JOIN guilds g ON g.guild_id = p.home_guild
     WHERE mp.match_id IN (${ids.map(() => "?").join(",")})`, ...ids);
}
