// Cadesim Ladder: a Discord bot for one alliance-wide Cadesim ladder, shared by
// every server it's added to. Runs as a Cloudflare Worker with a D1 database.

import { verifyRequest, json } from "./discord.js";
import { ensureSchema } from "./db.js";
import { handle, autoConfirm, registerCommands } from "./ladder.js";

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
      return json(await handle(interaction, env));
    }

    if (url.pathname === "/") {
      return new Response("⚓ The Cadesim Ladder bot is running.", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    return new Response("Not found", { status: 404 });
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
    })());
  },
};
