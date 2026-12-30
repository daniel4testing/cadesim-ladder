// The database (Cloudflare D1). The tables are created automatically the first time.

const SCHEMA = [
  // One row per player, by Discord user ID (the same in every server).
  // pirate is their display name (their choice, not unique); username is their Discord @username.
  // pirate_key is kept unique per player ("id:<user ID>"). home_guild is their home server.
  `CREATE TABLE IF NOT EXISTS players (
    user_id TEXT PRIMARY KEY,
    pirate TEXT NOT NULL,
    pirate_key TEXT NOT NULL UNIQUE,
    home_guild TEXT NOT NULL,
    registered_at INTEGER NOT NULL,
    retired INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS players_by_home ON players (home_guild)`,
  // Ratings, one row per pirate per mode ("duel" or "team")
  `CREATE TABLE IF NOT EXISTS ratings (
    user_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    rating INTEGER NOT NULL,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    games INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, mode))`,
  // Each server's ladder channel, and its name for the website
  `CREATE TABLE IF NOT EXISTS guilds (
    guild_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    name TEXT,
    setup_by TEXT,
    setup_at INTEGER,
    weekly INTEGER NOT NULL DEFAULT 1,
    last_weekly TEXT)`,
  // Every reported match. status: pending, disputed, confirmed or cancelled
  `CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mode TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    reporter TEXT NOT NULL,
    status TEXT NOT NULL,
    reported_at INTEGER NOT NULL,
    settled_at INTEGER,
    rated INTEGER,
    day TEXT,
    lineup TEXT)`,
  // Who was in each match, on which side (W = winners, L = losers), and their rating change
  `CREATE TABLE IF NOT EXISTS match_players (
    match_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    side TEXT NOT NULL,
    confirmer INTEGER NOT NULL DEFAULT 0,
    before_rating INTEGER,
    after_rating INTEGER,
    PRIMARY KEY (match_id, user_id))`,
  // Open challenges and "looking for a duel" posts. kind: challenge or queue.
  // status: open, accepted, reported, declined, withdrawn or expired
  `CREATE TABLE IF NOT EXISTS challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    challenger TEXT NOT NULL,
    opponent TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    match_id INTEGER)`,
  `CREATE INDEX IF NOT EXISTS matches_by_status ON matches (status, reported_at)`,
  `CREATE INDEX IF NOT EXISTS matches_by_settled ON matches (status, settled_at)`,
  `CREATE INDEX IF NOT EXISTS match_players_by_user ON match_players (user_id)`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`,
  // The activity log: who joined, renamed, reported, confirmed, disputed, challenged…
  // guild_id is the server the entry belongs to (for managers' view of their own servers).
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor TEXT,
    action TEXT NOT NULL,
    target TEXT,
    match_id INTEGER,
    guild_id TEXT,
    detail TEXT)`,
  `CREATE INDEX IF NOT EXISTS activity_by_guild ON activity (guild_id, id)`,
  // Goals set by server managers: play this many games between two dates to unlock a prize for the
  // top of the ladder. games: any, duel or team. ladder: duel or team, whose top wins the prize.
  // closed_at, final_count and winner are filled in once it's over.
  `CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    prize TEXT NOT NULL,
    target INTEGER NOT NULL,
    games TEXT NOT NULL,
    ladder TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0,
    closed_at INTEGER,
    final_count INTEGER,
    winner TEXT)`,
  `CREATE INDEX IF NOT EXISTS goals_by_guild ON goals (guild_id, ends_at)`,
];

let ready = false;
export async function ensureSchema(env) {
  if (ready) return;
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  // Columns added after the first version: add them to older databases
  for (const sql of [
    "ALTER TABLE guilds ADD COLUMN name TEXT",
    "ALTER TABLE guilds ADD COLUMN weekly INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE guilds ADD COLUMN last_weekly TEXT",
    "ALTER TABLE players ADD COLUMN retired INTEGER NOT NULL DEFAULT 0",
    // 2026-12: Discord usernames, screenshot proofs, and where a result was reported from
    "ALTER TABLE players ADD COLUMN username TEXT",
    "ALTER TABLE matches ADD COLUMN source TEXT",
    "ALTER TABLE matches ADD COLUMN proof_channel TEXT",
    "ALTER TABLE matches ADD COLUMN proof_message TEXT",
    "ALTER TABLE matches ADD COLUMN proof_url TEXT",
    "ALTER TABLE matches ADD COLUMN proof_expires INTEGER",
    "CREATE INDEX IF NOT EXISTS players_by_username ON players (username)",
    // 2026-12: Discord DMs (opt-in), and where a challenge was posted so the website can update it
    "ALTER TABLE players ADD COLUMN dm_challenges INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE players ADD COLUMN dm_results INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE challenges ADD COLUMN message_id TEXT",
    "ALTER TABLE challenges ADD COLUMN source TEXT",
    // 2026-12: Cadesim bots filling empty places in team battles (how many on each side)
    "ALTER TABLE matches ADD COLUMN bots_w INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE matches ADD COLUMN bots_l INTEGER NOT NULL DEFAULT 0",
  ]) {
    try {
      await env.DB.prepare(sql).run();
    } catch {
      // already there
    }
  }
  // Display names no longer need to be unique: identity is the Discord ID. Once, give every
  // player a unique key based on their ID instead of their name.
  const moved = await env.DB.prepare("SELECT value FROM meta WHERE key = 'keys_by_id'").first();
  if (!moved) {
    await env.DB.batch([
      env.DB.prepare("UPDATE players SET pirate_key = 'id:' || user_id"),
      env.DB.prepare("INSERT INTO meta (key, value) VALUES ('keys_by_id', '1') ON CONFLICT (key) DO NOTHING"),
    ]);
  }
  ready = true;
}

export const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
export const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
export const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
export const stmt = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
export const marks = (list) => list.map(() => "?").join(",");

/**
 * Adds an entry to the activity log. Never fails the action it records: a logging problem is only
 * written to the Worker's logs.
 */
export async function logActivity(env, { actor = null, action, target = null, match = null, guild = null, detail = null }) {
  try {
    await env.DB.prepare("INSERT INTO activity (at, actor, action, target, match_id, guild_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(Date.now(), actor, action, target, match, guild, detail == null ? null : String(detail).slice(0, 300)).run();
  } catch (err) {
    console.error("Couldn't write to the activity log:", err.message);
  }
}
