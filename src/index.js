// Cadesim Ladder: a Discord bot for one alliance-wide Cadesim ladder, shared by
// every server it's added to. Runs as a Cloudflare Worker with a D1 database.

import { verifyRequest, json } from "./discord.js";
import { ensureSchema } from "./db.js";
import { handle, autoConfirm, registerCommands, fillServerNames } from "./ladder.js";
import { ladderData } from "./site.js";

export default {
  async fetch(request, env) {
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
      return json(await handle(interaction, env, url.origin));
    }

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

    // Everything else is the leaderboard site in /public
    return env.ASSETS.fetch(request);
  },

  // Every 5 minutes (wrangler.toml): register the commands if they changed, count unconfirmed results
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      await ensureSchema(env);
      try {
        await registerCommands(env);
      } catch (err) {
        console.error("Couldn't register the commands (will retry):", err.message);
      }
      try {
        await autoConfirm(env);
      } catch (err) {
        console.error("Auto-confirm failed:", err);
      }
      try {
        await fillServerNames(env);
      } catch (err) {
        console.error("Server names failed:", err);
      }
    })());
  },
};
