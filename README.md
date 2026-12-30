# Cadesim Ladder

A Discord bot for **one Cadesim ladder shared by every flag**. Add it to any number of flag servers: everyone plays on the same leaderboard, and each server also has its own leaderboard for its pirates.

It runs as a Cloudflare Worker with a D1 database (both free), so there's no server to keep online. The same Worker also hosts the **leaderboard website**.

---

## How it works

- **Who you are is your Discord account.** Each player has a **display name** of their choice (their pirate name, a nickname…), which doesn't have to be unique, and their **Discord @username**, shown underneath so lookalikes can't be confused. Ratings are tied to the Discord account, so a player is the same in every server.
- **Joining:** sign in on the website with Discord (choose a display name and home server), or `/cadesim register name:...` in Discord. **Server managers can register someone by their Discord user ID** (`/cadesim-admin register` or on the website), for people who haven't joined.
- **Home server:** a player's home server lists them on its own leaderboard. Changing it (on the website, or `/cadesim register` in another server) keeps their ratings.
- **Finding a duel:** challenge someone with the **Challenge to a duel** button on their page on the website, from your account page, or with `/cadesim challenge` (open for 24 hours). The bot posts it in your home server's ladder channel, pinging them, with Accept / Decline buttons; they can also answer on the website, where an accepted challenge has a **Report result** button with the opponent already filled in. `/cadesim queue` lets anyone on the ladder take you on (open for 1 hour).
- **Discord DMs (opt-in):** on the website's account page, players can turn on DMs from the bot for challenges (when they're challenged, and when their challenges are answered) and for results involving them (to confirm or dispute). They're off by default, and only arrive if the player allows DMs from members of a server the bot is in.
- **Activity log:** every change is recorded: who joined, changed name or home server, registered someone, reported, confirmed, disputed, cancelled or settled a match, results counted automatically, and challenges. Server managers see their own servers' log on the website (**Activity log**); ladder admins (`LADDER_ADMINS` in `wrangler.toml`) see everything. Once accepted, the message shows "*Name* won" buttons: after the fight, either duelist clicks the winner and the other confirms.
- **Reporting on the website** (**Report a battle**): duel or team battle, pick the players by typing their display name or @username, say who won, and add the **screenshot of the Cadesim result** (choose it, drag it in or paste it). The bot posts the result with the screenshot in the reporter's home server's ladder channel, with Confirm / Dispute buttons. **Server managers can report for other players** (e.g. when they forget), including team battles.
- **Cadesim bots (uneven teams):** when someone's missing and Cadesim fills their place with a bot, add a **🤖 Cadesim bot** to that team: **+ Add a Cadesim bot** on the website, or `my_bots:` / `their_bots:` in `/cadesim team`. A 3v2 is reported as 3 vs 2 + bot (the teams must still come out equal). A bot counts at a rating of 900 (Distinguished) towards its team's strength, but isn't a player: it has no rating and isn't on the ladder. So a team that wins despite carrying a bot gains a little more, and one that loses with a bot drops a little less. (`BOT_RATING` in `src/ladder.js`.)
- **Reporting in Discord:** `/cadesim duel` or `/cadesim team`, with an optional `proof:` screenshot. Every player box searches **ladder players** by display name or @username as you type.
- **Confirming:** results **count automatically after 24 hours unless someone disputes them**. The other side can **Confirm** early or **Dispute**, from the buttons in Discord or under **Results waiting** in their account on the website. Disputes go to that server's managers, who also see them there.
- **Weekly post:** every Monday from 17:00 UTC, each server's ladder channel gets its top 5 in team battles, its top 3 duelists, the week's biggest climber, the longest streak, how many battles were fought and any running goal. Turn it off with `/cadesim-setup weekly_post:False`.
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

The site (https://cadesim.ostras.net) shows the ladder, read live from the same database as the bot:

- the last battle, drawn at the top: each pirate sails their rank's ship, and each flag has its own colour;
- **goals** set by server managers, with their progress (see below);
- every flag together, or one flag's own ladder (buttons, and a list when there are many);
- team battles or duels;
- every pirate's rank and how far the next one is, rating, wins and losses, win rate or streak, and home server;
- a search box (display names and @usernames), the battle log with rating changes and **screenshots**, and the rank guide.

**Signed in with Discord**, the website also has:

- **Report a battle**, with the screenshot (see above);
- your name, which opens your account. **Results waiting**: results you played in or reported that haven't counted yet, to confirm, dispute or cancel; managers also see disputes in their servers;
- **Your profile**: change your display name and home server;
- **Manage** (server managers): goals, adding someone by Discord user ID, and the activity log;
- **Challenges**: incoming (Accept / Decline), sent (Withdraw), accepted (Report result), and a box to challenge someone; plus a **Challenge to a duel** button on every player's page;
- **Notifications**: the opt-in Discord DMs;
- **Activity log** (server managers and ladder admins).

### Goals

A server manager sets a goal on the **Manage** page: a number of battles, the first and last day, which battles count (duels, team battles or both), a prize, and whose top wins it (the team battle or the duel ladder). Every flag's battles count together. The website only keeps the count and names the winner: handing over the prize is up to the managers.

- A battle counts on the day it was **reported**, in game time (Pacific), once the result is **confirmed**. Games past the daily limit between the same players don't count, as for ratings.
- Results reported on the last day can still be confirmed, so a goal closes 25 hours after it ends. Then its count and winner are kept, whatever happens on the ladder later. A dispute still open at that point doesn't count.
- Only managers of the server a goal was set for can change or remove it. Each server can have 3 goals at once. A finished goal stays on the ladder for two weeks.

Signing in only asks Discord for your identity and your server list (to know which ladder servers you're in, and where you're a manager). It never posts anything for you.

Clicking a player opens their page (`?id=<Discord user ID>`; old `?pirate=Name` links still work): their duel and team ratings with ranks, a chart of their rating over time with the rank lines marked, their best wins, their biggest rival, every battle with its rating change, and a link to their Yoweb page (the ocean is set by `OCEAN` near the top of the script in `public/index.html`). `/cadesim stats` in Discord links there too. Links can be shared: `?server=<server ID>` opens one server's ladder and `mode=duel` opens duels (team battles come first). The `/cadesim ladder` reply in Discord links to the matching page. The page works on phones.

## Commands

| Command | Who | What it does |
|---|---|---|
| `/cadesim-setup channel:#cadesim` | Server managers | Picks the channel where this server uses the ladder. Run it once per server: the bot posts how to join there, or says which permissions it's missing. Add `weekly_post:False` to turn off the Monday post. |
| `/cadesim-admin register discord_id:... name:...` | Server managers | Puts someone on the ladder by their Discord user ID (Developer Mode: right-click them › Copy User ID), with this server as home. |
| `/cadesim-admin duel winner:... loser:... proof:` | Server managers | Reports a duel for two other players. Either of them can dispute it. |
| `/cadesim-admin rename pirate:... new_name:...` | Server managers | Changes the display name of one of this server's players. |
| `/cadesim-admin remove pirate:...` | Server managers | Takes one of this server's players off the ladders. Their past matches stay, and `/cadesim register` brings them back with their ratings. |
| `/cadesim register name:...` | Everyone | Join the ladder, change your display name, or move to this server's ladder. |
| `/cadesim challenge opponent:...` | Everyone | Challenge someone to a duel, with Accept / Decline buttons. |
| `/cadesim queue` | Everyone | "Looking for a duel": the first player to click **Fight me** takes it. |
| `/cadesim duel opponent:... result:... proof:` | Everyone | Report a 1v1 result, optionally with the screenshot. |
| `/cadesim team result:... opponent1:... my_bots: their_bots: proof:` | Everyone | Report a team battle, up to 4 ships per side. You're on your own team automatically. If Cadesim filled an empty place with a bot, add it with `my_bots` or `their_bots`; both sides must come out equal. |
| `/cadesim ladder` | Everyone | The team battle leaderboard, all flags. Add `scope:This server` for this server's own, and `mode:Duels` for duel ratings. |
| `/cadesim stats` | Everyone | A pirate's ratings, ranks, record, streak, recent matches and duel record against you. |
| `/cadesim resolve match:12 outcome:...` | Server managers | Settle a disputed or stuck result: count it, flip the winner, or cancel. Only the server where it was reported can settle it. |

Player boxes (`opponent`, `teammate…`, `pirate`, `winner`, `loser`) search ladder players as you type: pick from the list. "Server managers" means members with **Administrator** or **Manage Server** in that server, and they can only manage players whose home server is theirs. `/cadesim` only works in the channel picked with `/cadesim-setup`; `/cadesim-admin` works anywhere and only the manager sees its replies.

---

## Files

```
public/index.html the leaderboard website
public/art.js     its drawings: ships, sea, rocks and flags, all drawn in code
public/fonts/     its fonts, Grenze and Grenze Gotisch (SIL Open Font License)
src/index.js      entry point: receives Discord requests, serves the website's data, runs the 5-minute schedule
src/ladder.js     everything the ladder does (commands, buttons, ratings, leaderboards)
src/commands.js   the slash command definitions
src/db.js         the database tables (created automatically)
src/discord.js    helpers for talking to Discord (including posting screenshots)
src/site.js       the data the website shows (/api/ladder and /api/pirate)
src/goals.js      goals: setting them, counting battles, closing them
src/auth.js       signing in to the website with Discord (signed session cookies)
src/api.js        the website's actions: joining, reporting with a screenshot, confirming, admins
wrangler.toml     Worker settings: website folder, database, schedule, public key
package.json      project info for Cloudflare's build
```

## Settings

| Where | Name | What it is |
|---|---|---|
| `wrangler.toml` | `database_id` | The D1 database's ID (Cloudflare › Storage & Databases › D1). |
| `wrangler.toml` | `DISCORD_PUBLIC_KEY` | Discord Developer Portal › the app › General Information › Public Key. |
| `wrangler.toml` | `LADDER_ADMINS` | Discord user IDs, comma-separated, who can see the whole activity log (e.g. `"123456789012345678"`). Server managers always see their own servers'. |
| Cloudflare dashboard (**Secret**) | `DISCORD_BOT_TOKEN` | Developer Portal › the app › Bot › Reset Token. Only ever stored as a secret, never in a file on GitHub. |
| Cloudflare dashboard (**Secret**) | `DISCORD_CLIENT_SECRET` | Developer Portal › the app › OAuth2 › Reset Secret. For signing in on the website. |
| Cloudflare dashboard (**Secret**) | `SESSION_SECRET` | Any long random text (at least 32 characters). Signs the website's sign-in cookies; changing it signs everyone out. |

Rating rules (starting rating, how fast ratings move, the daily limit, the 24-hour auto-count), how long challenges and queue posts stay open, and when the weekly post goes out are constants at the top of `src/ladder.js`. If you change a **command** in `src/commands.js`, raise `COMMANDS_VERSION` by one so the bot sends the new version to Discord. It checks every 5 minutes.

The bot's profile picture, banner and message pictures are in `public/bot/`, and `src/look.js` holds the message colours. The bot sets its own picture and banner within 5 minutes of a deploy, once per `PROFILE_VERSION`: raise that number after changing them.

The database can be browsed in Cloudflare (Storage & Databases › D1 › cadesim-ladder › Explore Data). The tables are `players` (display name, Discord @username, home server, DM settings), `activity` (the activity log), `ratings`, `matches` (including where each screenshot was posted), `match_players`, `challenges`, `goals`, `guilds` (including each server's name for the website and its weekly post setting) and `meta`. New columns are added to older databases automatically. Screenshots themselves stay in Discord, in the ladder channel; the website asks the bot for a fresh link when showing one.

---

## Setting it up from scratch

1. **Discord app:** in the Developer Portal, create a new application. Under **Bot**, reset and copy the token. Under **General Information**, copy the Application ID and Public Key.
2. **Database:** in Cloudflare, go to Storage & Databases › D1 › Create and name it `cadesim-ladder`. Copy its Database ID.
3. **Config:** paste the Database ID and Public Key into `wrangler.toml`.
4. **GitHub:** create a repository and upload all the files, keeping the `src` folder.
5. **Cloudflare:** Workers & Pages › Create › Import a repository › pick the repo › Deploy. Then Settings › Variables and Secrets › add `DISCORD_BOT_TOKEN` as a **Secret**.
6. **Interactions URL:** in the Developer Portal › General Information, set **Interactions Endpoint URL** to the Worker's address plus `/interactions`, e.g. `https://cadesim.ostras.net/interactions`, and save. (Use your own domain: the Worker doesn't answer on its `….workers.dev` address, `workers_dev = false` in `wrangler.toml`.)
7. **Invite** the bot to each server with this link (put in your Application ID):
   `https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=117760`
   That asks for View Channels, Send Messages, Embed Links, Attach Files (screenshots) and Read Message History (to show screenshots on the website).
8. In each server, a manager runs `/cadesim-setup`. The commands appear within 5 minutes of the first deploy. Press Ctrl+R in Discord if they don't.
9. **Website sign-in:** in the Developer Portal › **OAuth2**, click **Add Redirect** and enter the Worker's address plus `/auth/callback` (e.g. `https://cadesim.ostras.net/auth/callback`), then **Save Changes**. On the same page, **Reset Secret** and copy it. In Cloudflare, add it as the Secret `DISCORD_CLIENT_SECRET`, and add a Secret `SESSION_SECRET` with any long random text.

## Updating from the version without website reporting

1. Upload the new files (`src/auth.js` and `src/api.js` are new; the others replace the old ones).
2. Do step 9 above (redirect, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`).
3. In each server's ladder channel, give the bot's role **Attach Files** and **Read Message History** (channel settings › Permissions), so it can post screenshots and the website can show them.

Existing players keep their ratings and history: their old pirate name becomes their display name, and their @username is filled in within a few minutes. The commands update by themselves within 5 minutes.

For challenges on the website, DMs and the activity log: put your Discord user ID in `LADDER_ADMINS` in `wrangler.toml` to see the whole log. Nothing else to set up. The log starts from the moment this version is deployed.

## When something isn't working

- **Look at the logs first:** Cloudflare › Workers & Pages › cadesim-ladder › **Logs**. Every error and warning the bot writes is kept there for 3 days. Only those are kept, not a record of each visit (`invocation_logs = false` in `wrangler.toml`), so players' IP addresses and locations are never stored.
- **Commands don't show up:** wait 5 minutes after deploying, then fully quit Discord (from the system tray) and reopen it, or try discord.com/app. Server Settings › Integrations › Cadesim Ladder shows whether the commands are registered. If they aren't, raise `COMMANDS_VERSION` in `src/commands.js` and wait another 5 minutes.
- **Discord won't save the Interactions Endpoint URL:** the Worker must be deployed first, and `DISCORD_PUBLIC_KEY` in `wrangler.toml` must match the portal.
- **"Something went wrong" replies:** check the logs. A missing or wrong `database_id` is the usual cause.
- **Auto-counted results aren't posted:** the bot can't see or post in that server's ladder channel. Check its channel permissions.
- **"The result couldn't be posted in the ladder channel" on the website:** the bot needs **View Channel**, **Send Messages** and **Attach Files** in that server's ladder channel. Nothing is saved when this happens, so the report can simply be sent again after fixing it.
- **Screenshots don't show on the website:** the bot needs **Read Message History** in the ladder channel, and the screenshot message mustn't have been deleted.
- **"Sign in with Discord" says something went wrong:** check the redirect in the Developer Portal › OAuth2 matches the Worker's address plus `/auth/callback` exactly, and that `DISCORD_CLIENT_SECRET` and `SESSION_SECRET` are set as Secrets.
- **DMs don't arrive:** the player must allow DMs from members of a server the bot is in (that server › Privacy Settings › Direct Messages), and have turned them on in their account page. Challenges and results are always posted in the ladder channel too.
- **No "Activity log" link:** it's for server managers (sign out and in again after getting the role) and for the IDs in `LADDER_ADMINS`.
- **Someone's server is missing when joining on the website:** the bot must be in that server and set up there with `/cadesim-setup`; then they sign out and in again.
- **The website shows "A flag server" instead of a name:** the bot couldn't read that server's name yet. It retries every 5 minutes; running `/cadesim-setup` again in that server also fixes it.
- **The website is blank or says the ladder couldn't be loaded:** check the logs, and that `wrangler.toml` still has the `[assets]` section.
