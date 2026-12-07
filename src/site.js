// Data for the leaderboard website (public/index.html), from /api/ladder

import { all } from "./db.js";
import { TIERS, tier } from "./ladder.js";

const PROVISIONAL_GAMES = 5;
const MAX_ROWS = 500;
const RECENT = 12;

export async function ladderData(env, mode, server) {
  const servers = await all(env,
    `SELECT g.guild_id AS id, COALESCE(g.name, 'A flag server') AS name, COUNT(r.user_id) AS players
     FROM guilds g
     LEFT JOIN players p ON p.home_guild = g.guild_id
     LEFT JOIN ratings r ON r.user_id = p.user_id AND r.mode = ? AND r.games > 0
     GROUP BY g.guild_id ORDER BY g.name`, mode);
  const current = server ? servers.find((s) => s.id === server) || null : null;
  if (server && !current) server = ""; // unknown server: show the alliance

  const rows = await all(env,
    `SELECT p.pirate, COALESCE(g.name, '') AS home, r.rating, r.wins, r.losses, r.games, r.streak
     FROM ratings r
     JOIN players p ON p.user_id = r.user_id
     LEFT JOIN guilds g ON g.guild_id = p.home_guild
     WHERE r.mode = ? AND r.games > 0 ${server ? "AND p.home_guild = ?" : ""}
     ORDER BY r.rating DESC, r.games DESC LIMIT ${MAX_ROWS}`, mode, ...(server ? [server] : []));

  const matches = await all(env,
    `SELECT x.id, x.settled_at AS at, x.rated FROM matches x
     WHERE x.status = 'confirmed' AND x.mode = ?
     ${server ? `AND EXISTS (SELECT 1 FROM match_players mp JOIN players p ON p.user_id = mp.user_id
                             WHERE mp.match_id = x.id AND p.home_guild = ?)` : ""}
     ORDER BY x.settled_at DESC, x.id DESC LIMIT ${RECENT}`, mode, ...(server ? [server] : []));
  const sides = matches.length
    ? await all(env,
      `SELECT mp.match_id, mp.side, mp.before_rating, mp.after_rating, p.pirate
       FROM match_players mp JOIN players p ON p.user_id = mp.user_id
       WHERE mp.match_id IN (${matches.map(() => "?").join(",")})`, ...matches.map((m) => m.id))
    : [];

  const side = (m, s) => sides.filter((x) => x.match_id === m.id && x.side === s)
    .map((x) => ({ pirate: x.pirate, change: m.rated ? x.after_rating - x.before_rating : null }));

  return {
    mode,
    server: current,
    servers,
    rows: rows.map((r) => ({
      pirate: r.pirate,
      home: r.home,
      rating: r.rating,
      tier: tier(r.rating),
      wins: r.wins,
      losses: r.losses,
      streak: r.streak,
      provisional: r.games < PROVISIONAL_GAMES,
    })),
    recent: matches.map((m) => ({ at: m.at, rated: Boolean(m.rated), winners: side(m, "W"), losers: side(m, "L") })),
    tiers: TIERS.map(([min, name]) => ({ min: Number.isFinite(min) ? min : null, name })),
    updated: new Date().toISOString(),
  };
}
