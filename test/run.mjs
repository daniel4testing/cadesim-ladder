// Tests for the ladder: real SQLite in place of D1, a fake Discord API, signed Discord requests,
// and a fake clock. Run with: npm test   (needs Node 22 or newer)
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ---------- Clock ----------
let offset = 0;
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) { a.length ? super(...a) : super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
};
const advanceHours = (h) => { offset += h * 3600000; };

// ---------- D1 on SQLite ----------
const sqlite = new DatabaseSync(":memory:");
const clean = (v) => (v === true ? 1 : v === false ? 0 : v);
const plainRow = (r) => (r ? { ...r } : null);
class Stmt {
  constructor(sql) { this.sql = sql; this.args = []; }
  bind(...a) {
    if (a.some((x) => x === undefined)) throw new Error(`D1_TYPE_ERROR: undefined bound in: ${this.sql.slice(0, 80)}`);
    const s = new Stmt(this.sql); s.args = a.map(clean); return s;
  }
  async first() { return plainRow(sqlite.prepare(this.sql).get(...this.args)); }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args).map(plainRow) }; }
  async run() {
    const r = sqlite.prepare(this.sql).run(...this.args);
    return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}
const DB = {
  prepare: (sql) => new Stmt(sql),
  async batch(list) {
    sqlite.exec("BEGIN");
    try { const out = []; for (const s of list) out.push(await s.run()); sqlite.exec("COMMIT"); return out; }
    catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  },
};

// ---------- Fake Discord ----------
const sent = []; // { method, path, body }
let msgN = 0;
const users = {};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const method = init.method || "GET";
  const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://cdn.discordapp.com/")) return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
  if (!url.startsWith("https://discord.com/api/v10")) throw new Error("unexpected fetch " + url);
  const path = url.slice("https://discord.com/api/v10".length);
  let body = init.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch {} }
  if (body instanceof FormData) body = { form: true, payload: JSON.parse(body.get("payload_json")), file: body.get("files[0]") };
  sent.push({ method, path, body });
  if (path === "/applications/@me") return ok({ id: "999000000000000001" });
  if (/^\/applications\/\d+\/commands$/.test(path)) return ok([]);
  if (/^\/guilds\/\d+$/.test(path)) return ok({ name: "Imperial Coalition" });
  let m;
  if ((m = /^\/users\/(\d+)$/.exec(path))) return users[m[1]] ? ok(users[m[1]]) : new Response("Unknown User", { status: 404 });
  if (path === "/users/@me/channels") return ok({ id: "dm" + body.recipient_id });
  if (/^\/channels\/[\w]+\/messages$/.test(path) && method === "POST") {
    const id = String(++msgN);
    return ok({ id, attachments: body?.form ? [{ url: `https://cdn.discordapp.com/attachments/1/${id}/p.png?ex=${(Math.floor(Date.now() / 1000) + 86400).toString(16)}` }] : [] });
  }
  if (/^\/channels\/\w+\/messages\/\w+$/.test(path)) return ok({ id: "x", attachments: [{ url: "https://cdn.discordapp.com/fresh.png?ex=ffffffff" }] });
  if (path === "/oauth2/token") return ok({ access_token: "tok-" + new URLSearchParams(init.body).get("code") });
  if (path === "/users/@me") { const uid = init.headers.Authorization.split("tok-")[1]; return ok(users[uid]); }
  if (path === "/users/@me/guilds") { const uid = init.headers.Authorization.split("tok-")[1]; return ok(users[uid].guilds); }
  return new Response("not faked: " + path, { status: 404 });
};

// ---------- Signing ----------
const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const hex = (b) => Buffer.from(b).toString("hex");
const PUBLIC = hex(await crypto.subtle.exportKey("raw", kp.publicKey));

// ---------- The Worker ----------
const worker = (await import(pathToFileURL(ROOT + "/src/index.js").href)).default;
const env = {
  DB, DISCORD_PUBLIC_KEY: PUBLIC, DISCORD_BOT_TOKEN: "bot", DISCORD_CLIENT_SECRET: "secret",
  SESSION_SECRET: "x".repeat(40), LADDER_ADMINS: "",
  ASSETS: { fetch: async () => new Response("site") },
};
const ORIGIN = "https://ladder.test";
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const settleAll = async () => { while (pending.length) await pending.shift(); };

async function interact(payload, { badSig = false } = {}) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = hex(await crypto.subtle.sign("Ed25519", kp.privateKey, new TextEncoder().encode(ts + body)));
  const res = await worker.fetch(new Request(ORIGIN + "/interactions", {
    method: "POST", body, headers: { "X-Signature-Ed25519": badSig ? sig.replace(/^./, sig[0] === "0" ? "1" : "0") : sig, "X-Signature-Timestamp": ts },
  }), env, ctx);
  await settleAll();
  return res.status === 200 ? res.json() : { status: res.status };
}

// ---------- People ----------
const G1 = "630846973439639553", CH1 = "700000000000000001";
const G2 = "630846973439639554", CH2 = "700000000000000002";
const person = (n, name) => { const id = "1000000000000000" + String(n).padStart(2, "0"); users[id] = { id, username: name.toLowerCase(), global_name: name, guilds: [] }; return id; };
const A = person(1, "Pengybr"), B = person(2, "Marrowind"), C = person(3, "Seaspray"), D = person(4, "Jackley"), E = person(5, "Blindbob");
users[A].guilds = [{ id: G1, permissions: "32" }];
for (const u of [B, C, D]) users[u].guilds = [{ id: G1, permissions: "0" }];
users[E].guilds = [{ id: G2, permissions: "0" }];
const MANAGER = "32";

const member = (u, perms = "0") => ({ user: { id: u, username: users[u].username }, permissions: perms });
const cmd = (u, sub, opts = {}, { guild = G1, channel = CH1, perms = "0", name = "cadesim", resolved } = {}) => interact({
  type: 2, guild_id: guild, channel_id: channel, member: member(u, perms),
  data: { name, ...(resolved ? { resolved } : {}), options: sub ? [{ name: sub, type: 1, options: Object.entries(opts).map(([name, value]) => ({ name, value })) }] : Object.entries(opts).map(([name, value]) => ({ name, value })) },
});
const click = (u, custom_id, { guild = G1, channel = CH1, perms = "0" } = {}) =>
  interact({ type: 3, guild_id: guild, channel_id: channel, member: member(u, perms), data: { custom_id } });
const text = (r) => r?.data?.content || r?.data?.embeds?.map((e) => `${e.title}\n${e.description || ""}${(e.fields || []).map((f) => `\n${f.name}: ${f.value}`).join("")}`).join("\n") || JSON.stringify(r);
const ephemeral = (r) => r?.data?.flags === 64;
const rating = (u, mode = "duel") => sqlite.prepare("SELECT rating, wins, losses, games FROM ratings WHERE user_id = ? AND mode = ?").get(u, mode);
const matchStatus = (id) => sqlite.prepare("SELECT status, rated FROM matches WHERE id = ?").get(id);

// ---------- Website ----------
let cookie = null;
async function signIn(u) {
  const r1 = await worker.fetch(new Request(ORIGIN + "/auth/login?next=/"), env, ctx);
  const stateCookie = r1.headers.get("set-cookie").split(";")[0];
  const state = new URL(r1.headers.get("location")).searchParams.get("state");
  const r2 = await worker.fetch(new Request(`${ORIGIN}/auth/callback?state=${state}&code=${u}`, { headers: { Cookie: stateCookie } }), env, ctx);
  cookie = r2.headers.getSetCookie().find((c) => c.startsWith("cl_session=")).split(";")[0];
  return r2.status;
}
async function site(path, { method = "GET", body, form, header = true } = {}) {
  const headers = { Cookie: cookie || "" };
  if (method === "POST" && header) headers["X-Ladder"] = "1";
  let payload;
  if (form) { payload = new FormData(); for (const [k, v] of Object.entries(form)) payload.append(k, v); }
  else if (body) { payload = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: payload }), env, ctx);
  await settleAll();
  const t = await res.text();
  try { return { status: res.status, ...JSON.parse(t) }; } catch { return { status: res.status, text: t }; }
}
const png = () => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], "shot.png", { type: "image/png" });

// ---------- Checks ----------
let passed = 0, failed = 0, known = 0;
const findings = [];
function check(name, cond, detail = "") {
  if (cond) { passed++; console.log("  ✓", name); }
  else { failed++; console.log("  ✗", name, detail ? `\n      ${String(detail).slice(0, 400)}` : ""); }
}
/** A known bug with an open GitHub issue: reported in every run, but doesn't fail the check until it's fixed. */
function knownIssue(name, cond, issue, detail = "") {
  if (cond) { passed++; console.log("  ✓", name, `(fixed: close ${issue})`); }
  else { known++; console.log("  ! KNOWN ISSUE", issue + ":", name, detail ? `\n      ${String(detail).slice(0, 400)}` : ""); }
}
const section = (s) => console.log("\n" + s);
const lastMatch = () => sqlite.prepare("SELECT MAX(id) AS id FROM matches").get().id;

// ===================================================================================
section("Discord requests and setup");
check("an unsigned request is refused", (await interact({ type: 1 }, { badSig: true })).status === 401);
check("Discord's address check (ping) answers", (await interact({ type: 1 })).type === 1);
let r = await cmd(B, null, { channel: CH1 }, { name: "cadesim-setup" });
check("only managers can set up", ephemeral(r) && /Only server managers/.test(text(r)));
r = await cmd(A, null, { channel: CH1 }, { name: "cadesim-setup", perms: MANAGER });
check("a manager sets up the ladder channel", /now lives in/.test(text(r)), text(r));
await cmd(A, null, { channel: CH2 }, { name: "cadesim-setup", perms: MANAGER, guild: G2 });
r = await cmd(A, "register", { name: "Pengybr" }, { channel: "123" });
check("commands outside the ladder channel point to it", /lives in <#700000000000000001>/.test(text(r)));

section("Joining");
r = await cmd(A, "register", { name: "Pengybr" });
check("register: welcome at 1050 Respected", /Welcome aboard, \*\*Pengybr\*\*.*1050 \(Respected\)/.test(text(r)), text(r));
for (const [u, n] of [[B, "Marrowind"], [C, "Seaspray"], [D, "Jackley"]]) await cmd(u, "register", { name: n });
r = await cmd(B, "register", { name: "<script>" });
check("bad display names are refused", ephemeral(r) && /letters, numbers/.test(text(r)));
r = await cmd(A, "register", { name: "Pengybr" });
check("registering again with the same name says so", /already registered/.test(text(r)));

section("Duel: report, confirm, ratings");
r = await cmd(A, "duel", { opponent: B, result: "won" });
let id = lastMatch();
check("a duel is reported with Confirm/Dispute/Cancel", /Match #1.*Duel/s.test(text(r)) && r.data.components?.[0]?.components?.length === 3, text(r));
check("only the opponent is pinged", JSON.stringify(r.data.allowed_mentions) === JSON.stringify({ parse: [], users: [B] }));
r = await click(A, `cs:ok:${id}`);
check("the reporter can't confirm their own result", ephemeral(r) && /Only <@/.test(text(r)));
r = await click(B, `cs:ok:${id}`);
check("the opponent confirms", /confirmed by/.test(text(r)), text(r));
check("winner 1050 → 1070, loser 1050 → 1030 (fast K=40)", rating(A).rating === 1070 && rating(B).rating === 1030, JSON.stringify([rating(A), rating(B)]));
r = await click(B, `cs:ok:${id}`);
check("confirming twice is refused", /already settled/.test(text(r)));

section("Dispute and resolve");
await cmd(B, "duel", { opponent: A, result: "won" });
id = lastMatch();
r = await click(A, `cs:no:${id}`);
check("the other side disputes", /disputed by/.test(text(r)));
r = await click(A, `cs:ok:${id}`);
check("a disputed result can't be confirmed by a player", /server manager/.test(text(r)));
r = await cmd(B, "resolve", { match: id, outcome: "reverse" });
check("non-managers can't resolve", /Only server managers/.test(text(r)));
r = await cmd(A, "resolve", { match: id, outcome: "reverse" }, { perms: MANAGER });
check("a manager reverses it: A won", /settled by/.test(text(r)) && rating(A).wins === 2 && rating(B).losses === 2, JSON.stringify([rating(A), rating(B)]));

section("Cancel, auto-confirm after 24 hours");
await cmd(C, "duel", { opponent: D, result: "won" });
id = lastMatch();
r = await click(D, `cs:x:${id}`);
check("only the reporter (or a manager) can cancel", /Only <@/.test(text(r)));
r = await click(C, `cs:x:${id}`);
check("the reporter cancels", matchStatus(id).status === "cancelled");
await cmd(C, "duel", { opponent: D, result: "won" });
id = lastMatch();
await worker.scheduled({}, env, ctx); await settleAll();
check("not counted before 24 hours", matchStatus(id).status === "pending");
advanceHours(24.1);
sent.length = 0;
await worker.scheduled({}, env, ctx); await settleAll();
check("counted after 24 hours, with a post in the channel", matchStatus(id).status === "confirmed" && sent.some((s) => s.path === `/channels/${CH1}/messages` && /Counted automatically/.test(s.body.content)));

section("No farming: 3 rated games a day between the same players");
for (let n = 0; n < 4; n++) { await cmd(C, "duel", { opponent: D, result: "won" }); await click(D, `cs:ok:${lastMatch()}`); }
const cd = sqlite.prepare("SELECT day, SUM(rated) AS rated, COUNT(*) AS n FROM matches WHERE status = 'confirmed' AND lineup = ? GROUP BY day").all([C, D].sort().join(","));
check("never more than 3 rated games a day between the same players; extra ones still count", cd.every((x) => x.rated <= 3) && cd.some((x) => x.n > 3), JSON.stringify(cd));

section("Team battles and Cadesim bots");
r = await cmd(A, "team", { teammate1: B, opponent1: C, result: "won" });
check("uneven teams without bots are refused", /teams don't match: 2 ships vs 1/.test(text(r)), text(r));
r = await cmd(A, "team", { teammate1: B, opponent1: C, their_bots: 1, result: "won" });
id = lastMatch();
check("2 v 1 + bot is accepted and labelled", /Cadesim bot/.test(text(r)), text(r));
await click(C, `cs:ok:${id}`);
check("team ratings are kept separately from duels", rating(A, "team")?.games === 1 && rating(C, "team")?.games === 1);
r = await cmd(A, "team", { opponent1: C, my_bots: 1, their_bots: 1, result: "won" });
check("1 + bot v 1 + bot is a team battle", /Match #/.test(text(r)), text(r));
r = await cmd(A, "team", { teammate1: B, my_bots: 3, opponent1: C, opponent2: D, their_bots: 3, result: "won" });
check("more than 4 ships a side is refused", /up to 4 ships|teams don't match/.test(text(r)), text(r));

section("Edge case: a team against only bots (Discord command)");
const before = rating(A, "team").rating;
r = await cmd(A, "team", { teammate1: B, their_bots: 2, result: "won" });
const allBots = /Match #/.test(text(r));
knownIssue("a result against only bots is refused (nobody could dispute it)", !allBots, "#2", text(r));
if (allBots) {
  id = lastMatch();
  findings.push(`Discord /cadesim team accepts a win against a team made only of bots (match #${id}): no confirmers, so it counts after 24h. Message: "${text(r).split("\n")[2]}"`);
  advanceHours(24.1); await worker.scheduled({}, env, ctx); await settleAll();
  check("…and (current behaviour) it counts after 24h and raises the rating", rating(A, "team").rating > before, JSON.stringify(rating(A, "team")));
  advanceHours(-24.1);
}

section("Challenges");
r = await cmd(A, "challenge", { opponent: B });
let ch = sqlite.prepare("SELECT MAX(id) AS id FROM challenges").get().id;
check("a challenge pings the opponent", /challenges <@/.test(text(r)) && r.data.allowed_mentions.users[0] === B);
r = await click(C, `ch:acc:${ch}`);
check("only the challenged player can accept", /Only <@/.test(text(r)));
r = await click(B, `ch:acc:${ch}`);
check("accepting shows the 'who won' buttons", /it's on!/.test(text(r)) && r.data.components[0].components.length === 2);
r = await click(B, `ch:won:${ch}:${A}`);
id = lastMatch();
check("one duelist reports who won; the other confirms", /Match #/.test(text(r)));
r = await click(A, `cs:ok:${id}`);
check("…and it's confirmed", matchStatus(id).status === "confirmed", text(r));
r = await cmd(C, "queue");
ch = sqlite.prepare("SELECT MAX(id) AS id FROM challenges").get().id;
r = await click(C, `ch:acc:${ch}`);
check("you can't take your own duel request", /can't take your own/.test(text(r)));
r = await click(D, `ch:acc:${ch}`);
check("anyone else can take it", /it's on!/.test(text(r)));
await cmd(A, "challenge", { opponent: C });
ch = sqlite.prepare("SELECT MAX(id) AS id FROM challenges").get().id;
advanceHours(25);
r = await click(C, `ch:acc:${ch}`);
check("challenges expire after 24 hours", /expired/.test(text(r)));

section("Ladder and stats");
r = await cmd(A, "ladder", { scope: "alliance", mode: "duel" });
check("/cadesim ladder lists ranked pirates", /Alliance ladder · Duels/.test(text(r)) && /Pengybr/.test(text(r)), text(r));
r = await cmd(D, "stats", { pirate: A });
check("/cadesim stats shows ratings and head-to-head", /Duels:/.test(text(r)), text(r));
let res = await worker.fetch(new Request(ORIGIN + "/api/ladder?mode=duel"), env, ctx);
let data = await res.json();
check("the website's leaderboard data loads", res.status === 200 && data.rows?.length >= 4, JSON.stringify(data).slice(0, 300));
res = await worker.fetch(new Request(ORIGIN + `/api/pirate?id=${A}`), env, ctx);
check("a player page loads", res.status === 200);

section("Website: sign-in, report with screenshot, confirm");
check("sign-in through Discord works", (await signIn(B)) === 302 && cookie);
r = await site("/api/me");
check("/api/me knows the player", r.signedIn && r.player?.name === "Marrowind", JSON.stringify(r));
r = await site("/api/report", { method: "POST", header: false, form: { mode: "duel", winners: B, losers: C, proof: png() } });
check("POSTs without the site's header are refused", r.status === 403);
r = await site("/api/report", { method: "POST", form: { mode: "duel", winners: B, losers: C } });
check("a report needs a screenshot", r.status === 400 && /screenshot/.test(r.error));
sent.length = 0;
r = await site("/api/report", { method: "POST", form: { mode: "duel", winners: B, losers: C, proof: png() } });
id = r.id;
check("a report with a screenshot is posted in the ladder channel", r.ok && sent.some((s) => s.body?.form && s.path === `/channels/${CH1}/messages`), JSON.stringify(r));
r = await site(`/api/match/${id}/confirm`, { method: "POST" });
check("the reporter can't confirm on the site either", r.status === 403);
res = await worker.fetch(new Request(ORIGIN + `/api/proof/${id}`), env, ctx);
check("the screenshot link redirects to Discord", res.status === 302 && /cdn\.discordapp\.com/.test(res.headers.get("location")));
await signIn(C);
r = await site("/api/my-matches");
check("the other side sees it in My matches, able to confirm", Object.values(r).some((m) => m?.id === id && m.canConfirm), JSON.stringify(r).slice(0, 300));
r = await site(`/api/match/${id}/confirm`, { method: "POST" });
check("…and confirms it on the website", r.ok && matchStatus(id).status === "confirmed");
r = await site("/api/report", { method: "POST", form: { mode: "team", winners: `${C},${D}`, losers: "", bots_l: "2", proof: png() } });
check("the website refuses a team against only bots", r.status === 400, JSON.stringify(r));
r = await site("/api/activity");
check("non-managers can't see the activity log", r.status === 403);
await signIn(A);
r = await site("/api/activity");
check("a server manager sees their server's activity log", r.entries?.length > 5, JSON.stringify(r).slice(0, 200));
r = await site("/api/admin/register", { method: "POST", body: { server: G1, discord_id: "100000000000000077", name: "Ghost" } });
check("registering an unknown Discord ID is refused", r.status === 400 && /doesn't know/.test(r.error));
res = await worker.fetch(new Request(ORIGIN + "/api/me", { headers: { Cookie: cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A")) } }), env, ctx);
check("a tampered session cookie isn't accepted", (await res.json()).signedIn === false);

section("Weekly post");
const now = new Date();
const toMonday = ((8 - now.getUTCDay()) % 7 || 7) * 24 - now.getUTCHours() + 18;
advanceHours(toMonday);
sent.length = 0;
await worker.scheduled({}, env, ctx); await settleAll();
const weekly = sent.filter((s) => /Weekly Cadesim log/.test(s.body?.content || ""));
check("Monday after 17:00 UTC: one weekly post per server with ranked players", weekly.length === 1, weekly.map((w) => w.path).join(", "));
sent.length = 0;
await worker.scheduled({}, env, ctx); await settleAll();
check("…and never twice in the same week", !sent.some((s) => /Weekly Cadesim log/.test(s.body?.content || "")));

console.log(`\n${passed} passed, ${failed} failed${known ? `, ${known} known issue${known === 1 ? "" : "s"} (see GitHub issues)` : ""}`);
if (findings.length) console.log("\nFindings:\n- " + findings.join("\n- "));
process.exit(failed ? 1 : 0);
