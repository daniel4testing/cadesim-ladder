// Cadesim Ladder: a Discord bot for one Cadesim ladder, shared by
// every server it's added to. Runs as a Cloudflare Worker with a D1 database.

import { verifyRequest, json } from "./discord.js";
import { ensureSchema } from "./db.js";
import { handle, autoConfirm, registerCommands, fillServerNames, fillUsernames, weeklyPosts } from "./ladder.js";
import { ladderData, pirateData } from "./site.js";
import { run } from "./db.js";
import { login, callback, logout } from "./auth.js";
import { handleApi } from "./api.js";
import { closeGoals } from "./goals.js";
import { applyProfile } from "./look.js";

let originSaved = false;

export default {
  // Every request. Errors are written to the log (only errors and warnings are kept: see wrangler.toml).
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      console.error(`${request.method} ${new URL(request.url).pathname} failed:`, err instanceof Error ? err.stack ?? err.message : err);
      throw err;
    }
  },

  // Every 5 minutes (wrangler.toml): register the commands if they changed, count unconfirmed
  // results, close finished goals, fill in server names, and on Mondays post each server's weekly ladder
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await ensureSchema(env);
      } catch (err) {
        console.error("Database setup failed (will retry):", err);
        return;
      }
      try {
        await registerCommands(env);
      } catch (err) {
        console.error("Couldn't register the commands (will retry):", err.message);
      }
      try {
        await applyProfile(env);
      } catch (err) {
        console.error("Couldn't set the bot's picture:", err.message);
      }
      try {
        await autoConfirm(env);
      } catch (err) {
        console.error("Auto-confirm failed:", err);
      }
      try {
        await closeGoals(env);
      } catch (err) {
        console.error("Closing goals failed:", err);
      }
      try {
        await fillServerNames(env);
      } catch (err) {
        console.error("Server names failed:", err);
      }
      try {
        await fillUsernames(env);
      } catch (err) {
        console.error("Usernames failed:", err);
      }
      try {
        await weeklyPosts(env);
      } catch (err) {
        console.error("Weekly posts failed:", err);
      }
    })());
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);

  // Discord sends slash commands and button clicks here
  if (url.pathname === "/interactions" && request.method === "POST") {
    const body = await request.text();
    if (!(await verifyRequest(request, body, env.DISCORD_PUBLIC_KEY))) {
      return new Response("Bad request signature", { status: 401 });
    }
    const interaction = JSON.parse(body);
    if (interaction.type === 1) return json({ type: 1 }); // Discord checking that the address works
    await ensureSchema(env);
    if (!originSaved) {
      // Remembered so the weekly post can link to the site
      await run(env, "INSERT INTO meta (key, value) VALUES ('origin', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", url.origin);
      originSaved = true;
    }
    return json(await handle(interaction, env, url.origin, ctx));
  }

  // Signing in to the website with Discord
  if (url.pathname === "/auth/login") { await ensureSchema(env); return login(request, env, url); }
  if (url.pathname === "/auth/callback") {
    await ensureSchema(env);
    try {
      return await callback(request, env, url);
    } catch (err) {
      console.error("Sign-in failed:", err);
      return new Response("Signing in didn't work just now. Please go back and try again.", { status: 502 });
    }
  }
  if (url.pathname === "/auth/logout") return logout();

  // Data for the leaderboard site: /api/ladder?mode=duel&server=<server id>
  if (url.pathname === "/api/ladder") {
    const mode = url.searchParams.get("mode") === "team" ? "team" : "duel";
    const server = url.searchParams.get("server") || "";
    if (server && !/^\d{5,25}$/.test(server)) return json({ error: "That server isn't on the ladder." }, 400);
    try {
      await ensureSchema(env);
      const data = await ladderData(env, mode, server);
      return new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60" },
      });
    } catch (err) {
      console.error("Leaderboard data failed:", err);
      return json({ error: "The ladder couldn't be loaded just now." }, 502);
    }
  }

  // One player's page: /api/pirate?id=<Discord user ID> (or ?name= for old links)
  if (url.pathname === "/api/pirate") {
    const id = (url.searchParams.get("id") || "").trim();
    const name = (url.searchParams.get("name") || "").trim();
    if (!/^\d{17,20}$/.test(id) && (!name || name.length > 24)) return json({ error: "Which player?" }, 400);
    try {
      await ensureSchema(env);
      const data = await pirateData(env, { id, name });
      if (!data) return json({ error: "That player isn't on the ladder." }, 404);
      return new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60" },
      });
    } catch (err) {
      console.error("Pirate data failed:", err);
      return json({ error: "That pirate couldn't be loaded just now." }, 502);
    }
  }

  // The website's own actions (signing up, reporting, confirming…)
  if (url.pathname.startsWith("/api/")) {
    try {
      await ensureSchema(env);
      return await handleApi(request, env, url, ctx);
    } catch (err) {
      console.error("Website action failed:", err);
      return json({ error: "Something went wrong just now. Please try again." }, 502);
    }
  }

  // Everything else is the leaderboard site in /public
  return env.ASSETS.fetch(request);
}
