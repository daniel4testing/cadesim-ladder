# Cadesim Ladder

A Discord bot for **one Cadesim ladder shared by the whole alliance**. Add it to any number of flag servers: everyone plays on the same alliance leaderboard, and each server also has its own leaderboard for its pirates.

It runs as a Cloudflare Worker with a D1 database (both free), so there's no server to keep online. The same Worker also hosts the **leaderboard website**.

---

## How it works

- **Pirates register once** with `/cadesim register pirate:Name`. Their ratings are tied to their Discord account, so they're the same pirate in every server and can't be duplicated. Pirate names are unique.
- **Home server:** the server where a pirate registers is their home server, and its leaderboard lists them. Running `/cadesim register` in another server moves them there, keeping their ratings.
- **Finding a duel:** `/cadesim challenge` someone (open for 24 hours), or `/cadesim queue` to let anyone on the ladder take you on (open for 1 hour). Once accepted, the message shows "*Name* won" buttons: after the fight, either duelist clicks the winner and the other confirms.
- **Reporting:** results can also be reported directly with `/cadesim duel` or `/cadesim team`. Anyone on the other side clicks **Confirm**, and ratings update. **Dispute** sends it to that server's managers. Results nobody confirms count automatically after 24 hours.
- **Weekly post:** every Monday from 17:00 UTC, each server's ladder channel gets its top 5 duelists, the team battle leader, the week's biggest climber, the longest streak and how many battles were fought. Turn it off with `/cadesim-setup weekly_post:False`.
- **Two ratings per pirate:** one for duels (1v1) and one for team battles, each with its own leaderboard.
- **Ratings:** Elo, like chess. Everyone starts at 1050. Beating a stronger opponent earns more, and losing to a weaker one costs more. The first 10 games move faster so new players find their level, and players show as provisional until 5 games.
- **No farming:** only the first 3 games a day between the same players change ratings. Extra games still count as wins and losses.
- **Ranks** use Puzzle Pirates' standings:

| Rating | Rank |
|---|---|
| 1500+ | Ultimate |
| 1400 | Legendary |
| 1300 | Grand-Master |
| 1200 | Renowned |
| 1100 | Master |
| 1000 | Respected |
| 900 | Distinguished |
| 800 | Able |
| below 800 | Piddling |

## The leaderboard website

The Worker's address (e.g. `https://cadesim-ladder.YOUR-NAME.workers.dev`) shows the ladder, read live from the same database as the bot:

- the whole alliance, or one server's own ladder (dropdown);
- duels or team battles;
- every pirate's rank, rating, wins and losses, win rate and streak, with medals for the top 3 and each pirate's home server;
- a search box, recent battles with rating changes, and the rank guide.

Clicking a pirate opens their page (`?pirate=Name`): their duel and team ratings with ranks, a chart of their rating over time with the rank lines marked, their best wins, their biggest rival, every battle with its rating change, and a link to their Yoweb page (the ocean is set by `OCEAN` near the bottom of `public/index.html`). `/cadesim stats` in Discord links there too. Links can be shared: `?server=<server ID>` opens one server's ladder and `&mode=team` opens team battles. The `/cadesim ladder` reply in Discord links to the matching page. The page works in light and dark mode and on phones.

## Commands

| Command | Who | What it does |
|---|---|---|
| `/cadesim-setup channel:#cadesim` | Server managers | Picks the channel where this server uses the ladder. Run it once per server. Add `weekly_post:False` to turn off the Monday post. |
| `/cadesim-admin rename pirate:Name new_name:Name` | Server managers | Changes the name of one of this server's pirates. |
| `/cadesim-admin remove pirate:Name` | Server managers | Takes one of this server's pirates off the ladders and frees their name. Their past matches stay, and `/cadesim register` brings them back with their ratings. |
| `/cadesim register pirate:Name` | Everyone | Join the ladder, change your pirate name, or move to this server's ladder. |
| `/cadesim challenge opponent:@x` | Everyone | Challenge someone to a duel, with Accept / Decline buttons. |
| `/cadesim queue` | Everyone | "Looking for a duel": the first pirate to click **Fight me** takes it. |
| `/cadesim duel opponent:@x result:...` | Everyone | Report a 1v1 result. |
| `/cadesim team result:... opponent1:@x ...` | Everyone | Report a team battle, up to 4 per side. You're on your own team automatically, and both sides need the same number of players. |
| `/cadesim ladder` | Everyone | The alliance leaderboard. Add `scope:This server` for this server's own, and `mode:Team battles` for team ratings. |
| `/cadesim stats` | Everyone | A pirate's ratings, ranks, record, streak, recent matches and duel record against you. |
| `/cadesim resolve match:12 outcome:...` | Server managers | Settle a disputed or stuck result: count it, flip the winner, or cancel. Only the server where it was reported can settle it. |

"Server managers" means members with **Administrator** or **Manage Server** in that server, and they can only manage pirates whose home server is theirs. `/cadesim` only works in the channel picked with `/cadesim-setup`; `/cadesim-admin` works anywhere and only the manager sees its replies.

---

## Files

```
public/index.html the leaderboard website
src/index.js      entry point: receives Discord requests, serves the website's data, runs the 5-minute schedule
src/ladder.js     everything the ladder does (commands, buttons, ratings, leaderboards)
src/commands.js   the slash command definitions
src/db.js         the database tables (created automatically)
src/discord.js    helpers for talking to Discord
src/site.js       the data the website shows (/api/ladder and /api/pirate)
wrangler.toml     Worker settings: website folder, database, schedule, public key
package.json      project info for Cloudflare's build
```

## Settings

| Where | Name | What it is |
|---|---|---|
| `wrangler.toml` | `database_id` | The D1 database's ID (Cloudflare › Storage & Databases › D1). |
| `wrangler.toml` | `DISCORD_PUBLIC_KEY` | Discord Developer Portal › the app › General Information › Public Key. |
| Cloudflare dashboard (**Secret**) | `DISCORD_BOT_TOKEN` | Developer Portal › the app › Bot › Reset Token. Only ever stored as a secret, never in a file on GitHub. |

Rating rules (starting rating, how fast ratings move, the daily limit, the 24-hour auto-count), how long challenges and queue posts stay open, and when the weekly post goes out are constants at the top of `src/ladder.js`. If you change a **command** in `src/commands.js`, raise `COMMANDS_VERSION` by one so the bot sends the new version to Discord. It checks every 5 minutes.

The database can be browsed in Cloudflare (Storage & Databases › D1 › cadesim-ladder › Explore Data). The tables are `players`, `ratings`, `matches`, `match_players`, `challenges`, `guilds` (including each server's name for the website and its weekly post setting) and `meta`. New columns are added to older databases automatically.

---

## Setting it up from scratch

1. **Discord app:** in the Developer Portal, create a new application. Under **Bot**, reset and copy the token. Under **General Information**, copy the Application ID and Public Key.
2. **Database:** in Cloudflare, go to Storage & Databases › D1 › Create and name it `cadesim-ladder`. Copy its Database ID.
3. **Config:** paste the Database ID and Public Key into `wrangler.toml`.
4. **GitHub:** create a repository and upload all the files, keeping the `src` folder.
5. **Cloudflare:** Workers & Pages › Create › Import a repository › pick the repo › Deploy. Then Settings › Variables and Secrets › add `DISCORD_BOT_TOKEN` as a **Secret**.
6. **Interactions URL:** in the Developer Portal › General Information, set **Interactions Endpoint URL** to the Worker's address plus `/interactions`, e.g. `https://cadesim-ladder.YOUR-NAME.workers.dev/interactions`, and save.
7. **Invite** the bot to each server with this link (put in your Application ID):
   `https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=19456`
   That asks for View Channels, Send Messages and Embed Links.
8. In each server, a manager runs `/cadesim-setup`. The commands appear within 5 minutes of the first deploy. Press Ctrl+R in Discord if they don't.

## When something isn't working

- **Look at the logs first:** Cloudflare › Workers & Pages › cadesim-ladder › **Observability**. Click a row to see what the bot wrote during that run. Logging needs `[observability] enabled = true` in `wrangler.toml`.
- **Commands don't show up:** wait 5 minutes after deploying, then fully quit Discord (from the system tray) and reopen it, or try discord.com/app. Server Settings › Integrations › Cadesim Ladder shows whether the commands are registered. If they aren't, raise `COMMANDS_VERSION` in `src/commands.js` and wait another 5 minutes.
- **Discord won't save the Interactions Endpoint URL:** the Worker must be deployed first, and `DISCORD_PUBLIC_KEY` in `wrangler.toml` must match the portal.
- **"Something went wrong" replies:** check the logs. A missing or wrong `database_id` is the usual cause.
- **Auto-counted results aren't posted:** the bot can't see or post in that server's ladder channel. Check its channel permissions.
- **The website shows "A flag server" instead of a name:** the bot couldn't read that server's name yet. It retries every 5 minutes; running `/cadesim-setup` again in that server also fixes it.
- **The website is blank or says the ladder couldn't be loaded:** check the logs, and that `wrangler.toml` still has the `[assets]` section.
