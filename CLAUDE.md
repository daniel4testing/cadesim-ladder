# Working on Cadesim Ladder

A Discord bot and leaderboard website for one Cadesim ladder shared by the alliance's flag servers,
running as a Cloudflare Worker with a D1 database. `README.md` explains how it works; read it first.

## The owner

- The owner plays Puzzle Pirates as **Pengybr** (Imperial Coalition). They are not a developer:
  explain in plain words, give numbered steps, and say *why* when you find a problem.
- **Diagnose before fixing.** Reproduce a reported problem in a test before changing code.
- When they say "wait" or "nono", stop and listen: they know how the game and the ladder are used.
- **Ask before building something big**, offering 2–3 clear options. Don't over-ask on small fixes.
- **Be honest about limits:** say what couldn't be tested here (real Discord servers, real players).

## Rules

- `wrangler.toml` holds the owner's Cloudflare database link and settings. Change only what a task
  needs, starting from the current file, and say so in the pull request. Secrets are never in it.
- Logs keep errors and warnings only (`invocation_logs = false`): no players' IP addresses or
  locations. Code must `console.error` its own errors, because uncaught ones aren't recorded.
- The Worker only answers on cadesim.ostras.net (`workers_dev = false`). Discord's Interactions
  Endpoint URL and the sign-in redirect use that address.
- Database changes: `src/db.js` sets up the tables (`ensureSchema`). A change there must keep
  existing data and keep working on the old tables until it has run.

## How changes ship

1. Work on a branch and open a pull request with a plain-language summary: what changes, why, what
   was checked, and what the owner does after merging.
2. The **Tests** check runs `npm test` on the pull request. The owner merges.
3. Merging to `main` redeploys the Worker on Cloudflare by itself. Nothing else to release.

## Tests

`npm test` (Node 22 or newer, no install needed) runs `test/run.mjs`: the real Worker code against
SQLite in place of D1, a fake Discord API, signed Discord requests and a fake clock. Report the real
numbers. A known bug with an open GitHub issue is reported with `knownIssue(…, "#N")` instead of
failing the check; when it's fixed the test passes and says to close the issue. Never loosen a test
to make it pass: if the code is wrong, fix the code.
