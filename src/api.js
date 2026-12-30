// The website's own actions: signing up, reporting matches with a screenshot, confirming or disputing,
// and admins registering players. All need a signed-in session (see auth.js).

import { all, one, run, marks, logActivity } from "./db.js";
import { api, PROOF_TYPES, PROOF_MAX_BYTES, linkExpiry } from "./discord.js";
import { readSession } from "./auth.js";
import { managedGoals, saveGoal, removeGoal } from "./goals.js";
import {
  savePlayer, searchPlayers, cleanName, NAME_HELP, createMatch, saveProof, notRegistered, claim, settle,
  pirates, side, list, md, MODE_NAME, AUTO_CONFIRM_HOURS, MAX_TEAM, botsLabel, openChallenge, challengeMessage, resultButtons,
  dmChallenge, CHALLENGE_HOURS,
} from "./ladder.js";

const json = (payload, status = 200, extra = {}) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra } });
const fail = (error, status = 400) => json({ error }, status);

/** Ladder admins see the whole activity log: Discord user IDs in LADDER_ADMINS (wrangler.toml). */
const isLadderAdmin = (env, uid) => String(env.LADDER_ADMINS || "").split(",").map((s) => s.trim()).includes(uid);

export async function handleApi(request, env, url, ctx) {
  const path = url.pathname;
  const session = await readSession(request, env);

  // Screenshot of a match: sends the browser to a fresh Discord link (they expire after about a day)
  const proofMatch = /^\/api\/proof\/(\d+)$/.exec(path);
  if (proofMatch && request.method === "GET") return proof(env, Number(proofMatch[1]));

  if (path === "/api/me" && request.method === "GET") return me(env, session);

  if (!session) return fail("Sign in with Discord first.", 401);
  // Changes must come from this site's own pages (other sites can't add this header)
  if (request.method === "POST" && request.headers.get("X-Ladder") !== "1") return fail("That request didn't come from the ladder site.", 403);

  if (path === "/api/players" && request.method === "GET") {
    const q = (url.searchParams.get("q") || "").trim().replace(/^@/, "").toLowerCase().replace(/[%_]/g, "").slice(0, 40);
    const rows = q ? await searchPlayers(env, q, null, 12) : [];
    return json(rows.map((r) => ({ id: r.user_id, name: r.pirate, username: r.username, home: r.home })));
  }
  if (path === "/api/register" && request.method === "POST") return register(env, session, await request.json().catch(() => ({})));
  if (path === "/api/report" && request.method === "POST") return report(request, env, session);
  if (path === "/api/my-matches" && request.method === "GET") return myMatches(env, session);
  const action = /^\/api\/match\/(\d+)\/(confirm|dispute|cancel)$/.exec(path);
  if (action && request.method === "POST") return matchAction(env, session, Number(action[1]), action[2]);
  if (path === "/api/admin/register" && request.method === "POST") return adminRegister(env, session, await request.json().catch(() => ({})));
  if (path === "/api/notifications" && request.method === "POST") return notifications(env, session, await request.json().catch(() => ({})));
  if (path === "/api/challenge" && request.method === "POST") return sendChallenge(env, session, await request.json().catch(() => ({})), ctx);
  if (path === "/api/my-challenges" && request.method === "GET") return myChallenges(env, session);
  const ch = /^\/api\/challenge\/(\d+)\/(accept|decline|withdraw)$/.exec(path);
  if (ch && request.method === "POST") return challengeAction(env, session, Number(ch[1]), ch[2], ctx);
  if (path === "/api/goals" && request.method === "GET") return json(await managedGoals(env, session.managers));
  const goal = /^\/api\/goals(?:\/(\d+)(\/remove)?)?$/.exec(path);
  if (goal && request.method === "POST") {
    const id = goal[1] ? Number(goal[1]) : null;
    const done = goal[2] ? await removeGoal(env, session, id) : await saveGoal(env, session, await request.json().catch(() => ({})), id);
    return done.error ? fail(done.error, done.status) : json({ ok: true, id: done.id });
  }
  if (path === "/api/activity" && request.method === "GET") return activity(env, session, url);
  return fail("Not found.", 404);
}

async function me(env, session) {
  if (!session) return json({ signedIn: false });
  const player = await one(env,
    `SELECT p.pirate, p.home_guild, p.retired, p.dm_challenges, p.dm_results, COALESCE(g.name, '') AS home FROM players p
     LEFT JOIN guilds g ON g.guild_id = p.home_guild WHERE p.user_id = ?`, session.uid);
  const servers = session.guilds.length
    ? await all(env, `SELECT guild_id AS id, COALESCE(name, 'A flag server') AS name FROM guilds WHERE guild_id IN (${marks(session.guilds)}) ORDER BY name`, ...session.guilds)
    : [];
  return json({
    signedIn: true,
    user: { id: session.uid, username: session.username, name: session.name },
    player: player && !player.retired ? { name: player.pirate, home: player.home_guild, homeName: player.home,
      dmChallenges: Boolean(player.dm_challenges), dmResults: Boolean(player.dm_results) } : null,
    servers: servers.map((s) => ({ ...s, manager: session.managers.includes(s.id) })),
    canSeeLog: isLadderAdmin(env, session.uid) || session.managers.length > 0,
  });
}

async function register(env, session, body) {
  const name = cleanName(body.name);
  if (!name) return fail(NAME_HELP);
  const current = await one(env, "SELECT home_guild, retired FROM players WHERE user_id = ?", session.uid);
  const home = String(body.home || current?.home_guild || "");
  if (!session.guilds.includes(home) && !(current && !current.retired && current.home_guild === home)) {
    return fail("Pick one of your servers that uses the ladder as your home.");
  }
  const result = await savePlayer(env, { userId: session.uid, username: session.username, name, home, actor: session.uid, via: "website" });
  return json({ ok: true, created: result.created, name });
}

/** Reading the players a form sent: comma-separated user IDs. */
const ids = (v) => [...new Set(String(v || "").split(",").map((s) => s.trim()).filter((s) => /^\d{17,20}$/.test(s)))];

async function report(request, env, session) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return fail("That report couldn't be read. Please try again.");
  }
  const mode = form.get("mode") === "team" ? "team" : "duel";
  const winners = ids(form.get("winners"));
  const losers = ids(form.get("losers"));
  const everyone = [...winners, ...losers];
  const file = form.get("proof");

  // Who's reporting: a player in the match, or a server manager reporting for others
  const playing = everyone.includes(session.uid);
  const guild = String(form.get("server") || "");
  const asManager = session.managers.includes(guild);
  if (!playing && !asManager) return fail("You can only report matches you played in, unless you're a manager of the server you report it in.");

  if (!winners.length || !losers.length) return fail("Pick the players on both sides.");
  if (new Set(everyone).size !== everyone.length) return fail("Each player can only be in the match once.");
  if (mode === "duel" && (winners.length !== 1 || losers.length !== 1)) return fail("A duel is one player against one.");
  // Cadesim bots that filled empty places (team battles only)
  const bots = mode === "team"
    ? { w: Math.max(0, Math.min(3, Number(form.get("bots_w")) || 0)), l: Math.max(0, Math.min(3, Number(form.get("bots_l")) || 0)) }
    : { w: 0, l: 0 };
  if (mode === "team") {
    const a = winners.length + bots.w, b = losers.length + bots.l;
    if (a !== b) return fail(`The teams don't match: ${a} ships vs ${b}. If Cadesim gave a team a bot for a missing player, add a Cadesim bot to that team.`);
    if (a < 2) return fail("A team battle needs at least two ships a side. For 1v1, report a duel.");
    if (a > MAX_TEAM) return fail(`Teams can have up to ${MAX_TEAM} ships each, bots included.`);
  }
  const missing = await notRegistered(env, everyone);
  if (missing.length) return fail("Some of those players aren't on the ladder. Pick players from the search list.");

  if (!(file instanceof File) || !file.size) return fail("Add the screenshot of the Cadesim result.");
  const type = (file.type || "").split(";")[0];
  if (!PROOF_TYPES[type]) return fail("The screenshot must be an image (PNG, JPG, WebP or GIF).");
  if (file.size > PROOF_MAX_BYTES) return fail("The screenshot is too big (8 MB at most).");

  // Posted in the reporter's home server's ladder channel (or the server a manager picked)
  const me = await one(env, "SELECT home_guild FROM players WHERE user_id = ? AND retired = 0", session.uid);
  const postIn = asManager ? guild : me?.home_guild;
  const g = postIn ? await one(env, "SELECT guild_id, channel_id FROM guilds WHERE guild_id = ?", postIn) : null;
  if (!g) return fail(playing && !me ? "Join the ladder first (pick a display name), then report." : "That server's ladder channel isn't set up.");

  const confirmers = playing ? (winners.includes(session.uid) ? losers : winners) : everyone;
  const m = await createMatch(env, { mode, guild: g.guild_id, channel: g.channel_id, reporter: session.uid,
    winners, losers, confirmers, source: playing ? "site" : "site-admin", ctx: null, bots });
  const content = `${m.content}\n🌐 Reported on the website by <@${session.uid}>${playing ? "" : " (server manager, for the players)"} · screenshot below`;
  try {
    await saveProof(env, m.id, g.channel_id, { bytes: new Uint8Array(await file.arrayBuffer()), name: `match-${m.id}.${PROOF_TYPES[type]}`, type },
      { content: content.slice(0, 2000), components: m.components, allowed_mentions: { parse: [], users: confirmers } });
  } catch (err) {
    console.error(`Couldn't post match ${m.id} in ${g.channel_id}:`, err.message);
    await run(env, "UPDATE matches SET status = 'cancelled', settled_at = ? WHERE id = ?", Date.now(), m.id);
    return fail("The result couldn't be posted in the ladder channel, so it wasn't saved. A server manager should check that the bot can see that channel and post messages and files there.", 502);
  }
  // A result for an accepted challenge closes the challenge
  const challengeId = Number(form.get("challenge") || 0);
  if (challengeId && mode === "duel") {
    await run(env,
      `UPDATE challenges SET status = 'reported', match_id = ? WHERE id = ? AND status = 'accepted'
       AND ((challenger = ? AND opponent = ?) OR (challenger = ? AND opponent = ?))`,
      m.id, challengeId, winners[0], losers[0], losers[0], winners[0]);
  }
  return json({ ok: true, id: m.id, hours: AUTO_CONFIRM_HOURS });
}

async function myMatches(env, session) {
  // Matches you played in or reported, and, for server managers, disputes in the servers they manage
  const managed = session.managers.length ? `OR (x.status = 'disputed' AND x.guild_id IN (${marks(session.managers)}))` : "";
  const rows = await all(env,
    `SELECT DISTINCT x.* FROM matches x LEFT JOIN match_players mp ON mp.match_id = x.id
     WHERE x.status IN ('pending', 'disputed') AND (mp.user_id = ? OR x.reporter = ? ${managed})
     ORDER BY (x.status = 'disputed') DESC, x.reported_at DESC LIMIT 40`, session.uid, session.uid, ...session.managers);
  if (!rows.length) return json([]);
  const players = await all(env, `SELECT * FROM match_players WHERE match_id IN (${marks(rows)})`, ...rows.map((r) => r.id));
  const names = await pirates(env, [...new Set(players.map((p) => p.user_id))]);
  return json(rows.map((m) => {
    const ps = players.filter((p) => p.match_id === m.id);
    const confirmer = ps.some((p) => p.user_id === session.uid && p.confirmer);
    const manager = session.managers.includes(m.guild_id);
    return {
      id: m.id, mode: m.mode, status: m.status, reportedAt: m.reported_at,
      countsAt: m.reported_at + AUTO_CONFIRM_HOURS * 3600000,
      winners: [...side(ps, "W").map((u) => names[u] || "someone"), ...(m.bots_w ? [botsLabel(m.bots_w)] : [])],
      losers: [...side(ps, "L").map((u) => names[u] || "someone"), ...(m.bots_l ? [botsLabel(m.bots_l)] : [])],
      proof: Boolean(m.proof_message),
      canConfirm: (confirmer && m.status === "pending") || manager,
      canDispute: confirmer && m.status === "pending",
      canCancel: m.reporter === session.uid || manager,
      reportedByMe: m.reporter === session.uid,
      mine: ps.some((p) => p.user_id === session.uid) || m.reporter === session.uid,
    };
  }));
}

/** Confirm, dispute or cancel from the website: the same rules as the buttons in Discord. */
async function matchAction(env, session, id, action) {
  const match = await one(env, "SELECT * FROM matches WHERE id = ?", id);
  if (!match || !["pending", "disputed"].includes(match.status)) return fail(`Match #${id} is already settled.`, 409);
  const players = await all(env, "SELECT * FROM match_players WHERE match_id = ?", id);
  const confirmer = players.some((p) => p.user_id === session.uid && p.confirmer);
  const manager = session.managers.includes(match.guild_id);
  let note;

  if (action === "confirm") {
    if (!confirmer && !manager) return fail("Only the other side (or a server manager) can confirm this one.", 403);
    if (match.status === "disputed" && !manager) return fail("This result is disputed, so a server manager needs to settle it.", 403);
    if (!(await claim(env, id, ["pending", "disputed"]))) return fail(`Match #${id} is already settled.`, 409);
    note = `✅ **Match #${id}** · ${MODE_NAME[match.mode]} · confirmed by <@${session.uid}> on the website\n${await settle(env, match, players)}`;
    await logActivity(env, { actor: session.uid, action: match.status === "disputed" ? "match.settled" : "match.confirmed", match: id, guild: match.guild_id, detail: "website" });
  } else if (action === "dispute") {
    if (!confirmer) return fail("Only the other side can dispute this one.", 403);
    const changed = await run(env, "UPDATE matches SET status = 'disputed' WHERE id = ? AND status = 'pending'", id);
    if (!changed.meta.changes) return fail(`Match #${id} can't be disputed any more.`, 409);
    await logActivity(env, { actor: session.uid, action: "match.disputed", match: id, guild: match.guild_id, detail: "website" });
    const names = await pirates(env, players.map((p) => p.user_id));
    note = `⚠️ **Match #${id}** · ${MODE_NAME[match.mode]} · disputed by <@${session.uid}> on the website\n` +
      `Reported: ${list(names, side(players, "W"), match.bots_w)} beat ${list(names, side(players, "L"), match.bots_l)}\n` +
      `A server manager can settle it with \`/cadesim resolve match:${id}\`.`;
  } else {
    if (match.reporter !== session.uid && !manager) return fail("Only the person who reported it (or a server manager) can cancel it.", 403);
    const changed = await run(env, "UPDATE matches SET status = 'cancelled', settled_at = ? WHERE id = ? AND status IN ('pending', 'disputed')", Date.now(), id);
    if (!changed.meta.changes) return fail(`Match #${id} is already settled.`, 409);
    await logActivity(env, { actor: session.uid, action: "match.cancelled", match: id, guild: match.guild_id, detail: "website" });
    note = `🗑️ Match #${id} was cancelled by <@${session.uid}> on the website.`;
  }
  try {
    await api(env, `/channels/${match.channel_id}/messages`, "POST", { content: note.slice(0, 2000), allowed_mentions: { parse: [] } });
  } catch (err) {
    console.error(`Couldn't post the update for match ${id}:`, err.message);
  }
  return json({ ok: true });
}

async function adminRegister(env, session, body) {
  const guild = String(body.server || "");
  if (!session.managers.includes(guild)) return fail("You can only register players for a server you manage.", 403);
  const id = String(body.discord_id || "").trim();
  if (!/^\d{17,20}$/.test(id)) return fail("That doesn't look like a Discord user ID (17 to 20 digits).");
  const name = cleanName(body.name);
  if (!name) return fail(NAME_HELP);
  let user;
  try {
    user = await api(env, `/users/${id}`);
  } catch {
    return fail("Discord doesn't know that user ID. Check it and try again.");
  }
  if (user.bot) return fail("Bots can't be on the ladder.");
  const existing = await one(env, "SELECT home_guild, retired FROM players WHERE user_id = ?", id);
  if (existing && !existing.retired && existing.home_guild !== guild) return fail(`@${user.username} is already on the ladder from another server.`, 409);
  await savePlayer(env, { userId: id, username: user.username, name, home: guild, actor: session.uid, via: "website" });
  return json({ ok: true, name, username: user.username });
}

async function proof(env, id) {
  const m = await one(env, "SELECT proof_channel, proof_message, proof_url, proof_expires FROM matches WHERE id = ?", id);
  if (!m?.proof_message) return new Response("No screenshot for that match.", { status: 404 });
  let url = m.proof_url;
  if (!url || !m.proof_expires || m.proof_expires < Date.now() + 10 * 60000) {
    try {
      const msg = await api(env, `/channels/${m.proof_channel}/messages/${m.proof_message}`);
      url = msg.attachments?.[0]?.url;
      if (!url) return new Response("The screenshot was deleted from Discord.", { status: 404 });
      await run(env, "UPDATE matches SET proof_url = ?, proof_expires = ? WHERE id = ?", url, linkExpiry(url), id);
    } catch (err) {
      console.error(`Couldn't refresh the screenshot for match ${id}:`, err.message);
      return new Response("The screenshot couldn't be loaded from Discord just now.", { status: 502 });
    }
  }
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, max-age=600" } });
}

// ---------- Notifications (opt-in Discord DMs) ----------

async function notifications(env, session, body) {
  const p = await one(env, "SELECT user_id FROM players WHERE user_id = ? AND retired = 0", session.uid);
  if (!p) return fail("Join the ladder first.");
  await run(env, "UPDATE players SET dm_challenges = ?, dm_results = ? WHERE user_id = ?", body.challenges ? 1 : 0, body.results ? 1 : 0, session.uid);
  return json({ ok: true });
}

// ---------- Challenges from the website ----------

async function sendChallenge(env, session, body, ctx) {
  const me = await one(env, "SELECT user_id, home_guild FROM players WHERE user_id = ? AND retired = 0", session.uid);
  if (!me) return fail("Join the ladder first.");
  const opponent = String(body.opponent || "");
  if (opponent === session.uid) return fail("You can't challenge yourself.");
  if (!(await one(env, "SELECT user_id FROM players WHERE user_id = ? AND retired = 0", opponent))) return fail("Pick a player from the ladder.");
  const open = await one(env,
    `SELECT id FROM challenges WHERE kind = 'challenge' AND status IN ('open', 'accepted') AND created_at > ?
     AND ((challenger = ? AND opponent = ?) OR (challenger = ? AND opponent = ?))`,
    Date.now() - CHALLENGE_HOURS * 3600000, session.uid, opponent, opponent, session.uid);
  if (open) return fail("There's already an open challenge between you two.", 409);
  const g = await one(env, "SELECT guild_id, channel_id FROM guilds WHERE guild_id = ?", me.home_guild);
  if (!g) return fail("Your home server's ladder channel isn't set up.");

  const id = await openChallenge(env, { challenger: session.uid, opponent, guild: g.guild_id, channel: g.channel_id, source: "site", ctx });
  const msg = await challengeMessage(env, id, session.uid, opponent);
  try {
    const posted = await api(env, `/channels/${g.channel_id}/messages`, "POST", {
      content: `${msg.content}\n🌐 Sent from the website`, components: msg.components, allowed_mentions: { parse: [], users: [opponent] },
    });
    await run(env, "UPDATE challenges SET message_id = ? WHERE id = ?", posted.id, id);
  } catch (err) {
    console.error(`Couldn't post challenge ${id}:`, err.message);
    await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE id = ?", id);
    return fail("The challenge couldn't be posted in your ladder channel. A server manager should check the bot can post there.", 502);
  }
  return json({ ok: true, id, hours: CHALLENGE_HOURS });
}

async function myChallenges(env, session) {
  const since = Date.now() - 3 * 86400000;
  const rows = await all(env,
    `SELECT * FROM challenges WHERE kind = 'challenge' AND (challenger = ? OR opponent = ?)
     AND status IN ('open', 'accepted') AND created_at > ? ORDER BY created_at DESC LIMIT 20`,
    session.uid, session.uid, since);
  const life = CHALLENGE_HOURS * 3600000;
  const names = await pirates(env, [...new Set(rows.flatMap((c) => [c.challenger, c.opponent]))]);
  return json(rows.filter((c) => c.status === "accepted" || Date.now() - c.created_at < life).map((c) => {
    const incoming = c.opponent === session.uid;
    const other = incoming ? c.challenger : c.opponent;
    return {
      id: c.id, status: c.status, incoming, other, otherName: names[other] || "someone",
      expiresAt: c.created_at + life,
    };
  }));
}

/** Accept, decline or withdraw from the website: the same rules as the buttons in Discord. */
async function challengeAction(env, session, id, action, ctx) {
  const c = await one(env, "SELECT * FROM challenges WHERE id = ? AND kind = 'challenge'", id);
  if (!c) return fail("I can't find that challenge.", 404);
  if (c.status === "open" && Date.now() - c.created_at > CHALLENGE_HOURS * 3600000) {
    await run(env, "UPDATE challenges SET status = 'expired' WHERE id = ? AND status = 'open'", id);
    return fail("This challenge has expired.", 409);
  }
  if (c.status !== "open") return fail("This challenge has already been answered or closed.", 409);
  const names = await pirates(env, [c.challenger, c.opponent]);
  let edit, note, logAction, dmText;

  if (action === "accept" || action === "decline") {
    if (session.uid !== c.opponent) return fail("Only the challenged player can answer this.", 403);
    const to = action === "accept" ? "accepted" : "declined";
    const changed = await run(env, `UPDATE challenges SET status = '${to}' WHERE id = ? AND status = 'open'`, id);
    if (!changed.meta.changes) return fail("This challenge has already been answered.", 409);
    if (action === "accept") {
      edit = resultButtons(c.id, c.challenger, c.opponent, names).data;
      note = `<@${c.challenger}>, **${md(names[c.opponent])}** accepted your challenge on the website! ⚔️`;
      dmText = `⚔️ **${md(names[c.opponent])}** accepted your challenge! Fight in Cadesim, then report the result.`;
    } else {
      edit = { content: `🏳️ <@${c.opponent}> declined the challenge from <@${c.challenger}> (on the website).`, components: [] };
      dmText = `🏳️ **${md(names[c.opponent])}** declined your challenge.`;
    }
    logAction = `challenge.${to}`;
  } else {
    if (session.uid !== c.challenger && !session.managers.includes(c.guild_id)) return fail("Only the challenger can withdraw this.", 403);
    const changed = await run(env, "UPDATE challenges SET status = 'withdrawn' WHERE id = ? AND status = 'open'", id);
    if (!changed.meta.changes) return fail("This challenge has already been answered.", 409);
    edit = { content: `<@${c.challenger}> withdrew the challenge (on the website).`, components: [] };
    logAction = "challenge.withdrawn";
  }
  await logActivity(env, { actor: session.uid, action: logAction, target: session.uid === c.challenger ? c.opponent : c.challenger, guild: c.guild_id, detail: `#${id} (website)` });

  // Update the challenge message in Discord (or post a new one if it was sent from a slash command)
  try {
    if (c.message_id) await api(env, `/channels/${c.channel_id}/messages/${c.message_id}`, "PATCH", { ...edit, allowed_mentions: { parse: [] } });
    else if (!note) await api(env, `/channels/${c.channel_id}/messages`, "POST", { content: edit.content, allowed_mentions: { parse: [] } });
    if (note) {
      await api(env, `/channels/${c.channel_id}/messages`, "POST", c.message_id ? { content: note, allowed_mentions: { parse: [], users: [c.challenger] } }
        : { ...edit, content: `${note}\n${edit.content}`, allowed_mentions: { parse: [], users: [c.challenger] } });
    }
  } catch (err) {
    console.error(`Couldn't update challenge ${id} in Discord:`, err.message);
  }
  if (dmText) {
    const p = dmChallenge(env, [c.challenger], dmText);
    if (ctx) ctx.waitUntil(p); else await p;
  }
  return json({ ok: true, status: action === "withdraw" ? "withdrawn" : action === "accept" ? "accepted" : "declined" });
}

// ---------- The activity log ----------

const ACTIONS = {
  "player.joined": "joined the ladder",
  "player.registered": "put a player on the ladder",
  "player.returned": "came back to the ladder",
  "player.renamed": "changed a display name",
  "player.moved": "changed home server",
  "player.removed": "took a player off the ladder",
  "match.reported": "reported a match",
  "match.confirmed": "confirmed a match",
  "match.disputed": "disputed a match",
  "match.settled": "settled a disputed match",
  "match.cancelled": "cancelled a match",
  "match.counted": "counted a match automatically",
  "challenge.sent": "sent a challenge",
  "challenge.accepted": "accepted a challenge",
  "challenge.declined": "declined a challenge",
  "challenge.withdrawn": "withdrew a challenge",
  "goal.created": "set a goal",
  "goal.changed": "changed a goal",
  "goal.removed": "removed a goal",
};

async function activity(env, session, url) {
  const everything = isLadderAdmin(env, session.uid);
  if (!everything && !session.managers.length) return fail("The activity log is for server managers and ladder admins.", 403);
  const before = Number(url.searchParams.get("before") || 0) || Number.MAX_SAFE_INTEGER;
  const server = url.searchParams.get("server") || "";
  const scope = everything ? (server ? [server] : null) : session.managers.filter((g) => !server || g === server);
  if (scope && !scope.length) return json({ entries: [], everything });
  const rows = await all(env,
    `SELECT a.*, COALESCE(g.name, '') AS server FROM activity a LEFT JOIN guilds g ON g.guild_id = a.guild_id
     WHERE a.id < ? ${scope ? `AND a.guild_id IN (${marks(scope)})` : ""} ORDER BY a.id DESC LIMIT 60`,
    before, ...(scope || []));
  const who = [...new Set(rows.flatMap((r) => [r.actor, r.target]).filter(Boolean))];
  const people = who.length ? await all(env, `SELECT user_id, pirate, username FROM players WHERE user_id IN (${marks(who)})`, ...who) : [];
  const person = (id) => {
    if (!id) return null;
    const p = people.find((x) => x.user_id === id);
    return { id, name: p?.pirate || "someone", username: p?.username || null };
  };
  return json({
    everything,
    entries: rows.map((r) => ({
      id: r.id, at: r.at, action: r.action, what: ACTIONS[r.action] || r.action,
      actor: person(r.actor), target: person(r.target), match: r.match_id, server: r.server, detail: r.detail,
    })),
  });
}
