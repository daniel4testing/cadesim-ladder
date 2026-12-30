// The slash commands. If you change anything here, raise COMMANDS_VERSION by one
// so the bot sends the new version to Discord (it checks every 5 minutes).

export const COMMANDS_VERSION = "5";

const GUILD_ONLY = { contexts: [0], integration_types: [0] }; // servers only, not DMs
const MANAGERS_ONLY = String(1 << 5); // only shown to people who can Manage Server

const result = (team) => ({
  type: 3, name: "result", description: "How it went", required: true,
  choices: [
    { name: team ? "My team won" : "I won", value: "won" },
    { name: team ? "My team lost" : "I lost", value: "lost" },
  ],
});
// A player box: searches ladder players by display name or @username as you type (the value is their user ID)
const player = (name, description, required = false) =>
  ({ type: 3, name, description: `${description} (start typing a name)`, required, autocomplete: true, max_length: 100 });
const displayName = (name, description) => ({ type: 3, name, description, required: true, min_length: 2, max_length: 24 });
const proof = { type: 11, name: "proof", description: "Screenshot of the Cadesim result (optional)" };

export const COMMANDS = [
  {
    name: "cadesim",
    description: "The Cadesim ladder: join, find a duel, report results",
    type: 1,
    ...GUILD_ONLY,
    options: [
      { type: 1, name: "register", description: "Join the ladder, or change your display name",
        options: [displayName("name", "The name shown on the ladder, e.g. your pirate name")] },
      { type: 1, name: "challenge", description: "Challenge someone to a duel",
        options: [player("opponent", "Who you're challenging", true)] },
      { type: 1, name: "queue", description: "Look for a duel: anyone on the ladder can take it (open for 1 hour)" },
      { type: 1, name: "duel", description: "Report a 1v1 result",
        options: [player("opponent", "Who you fought", true), result(false), proof] },
      { type: 1, name: "team", description: "Report a team battle (same number of players on each side)",
        options: [
          result(true),
          player("opponent1", "Someone on the other team", true),
          player("teammate1", "Someone on your team"),
          player("teammate2", "Someone on your team"),
          player("teammate3", "Someone on your team"),
          player("opponent2", "Someone on the other team"),
          player("opponent3", "Someone on the other team"),
          player("opponent4", "Someone on the other team"),
          { type: 4, name: "my_bots", description: "Cadesim bots that filled empty places on your team", min_value: 0, max_value: 3 },
          { type: 4, name: "their_bots", description: "Cadesim bots that filled empty places on their team", min_value: 0, max_value: 3 },
          proof,
        ] },
      { type: 1, name: "ladder", description: "Show the leaderboard",
        options: [
          { type: 3, name: "scope", description: "Every flag, or only this server's pirates (every flag if you leave it out)",
            choices: [{ name: "All flags", value: "alliance" }, { name: "This server", value: "server" }] },
          { type: 3, name: "mode", description: "Team battles or duels (team battles if you leave it out)",
            choices: [{ name: "Team battles", value: "team" }, { name: "Duels", value: "duel" }] },
        ] },
      { type: 1, name: "stats", description: "A player's ratings and record",
        options: [player("pirate", "Who to look up (you if you leave it out)")] },
      { type: 1, name: "resolve", description: "Settle a disputed or stuck result (server managers)",
        options: [
          { type: 4, name: "match", description: "The match number", required: true, min_value: 1 },
          { type: 3, name: "outcome", description: "What to do with it", required: true,
            choices: [
              { name: "Count it as reported", value: "confirm" },
              { name: "The other side won", value: "reverse" },
              { name: "Cancel the match", value: "cancel" },
            ] },
        ] },
    ],
  },
  {
    name: "cadesim-setup",
    description: "Pick the channel where this server uses the Cadesim ladder",
    type: 1,
    ...GUILD_ONLY,
    default_member_permissions: MANAGERS_ONLY,
    options: [
      { type: 7, name: "channel", description: "The ladder channel", required: true, channel_types: [0] },
      { type: 5, name: "weekly_post", description: "Post this server's ladder there every Monday (on if you leave it out)" },
    ],
  },
  {
    name: "cadesim-admin",
    description: "Manage this server's players on the ladder",
    type: 1,
    ...GUILD_ONLY,
    default_member_permissions: MANAGERS_ONLY,
    options: [
      { type: 1, name: "register", description: "Put someone on the ladder by their Discord user ID",
        options: [
          { type: 3, name: "discord_id", description: "Their Discord user ID (Developer Mode: right-click them › Copy User ID)", required: true, min_length: 17, max_length: 20 },
          displayName("name", "Their display name on the ladder"),
        ] },
      { type: 1, name: "duel", description: "Report a duel for two other players",
        options: [player("winner", "Who won", true), player("loser", "Who lost", true), proof] },
      { type: 1, name: "rename", description: "Change a player's display name",
        options: [player("pirate", "The player", true), displayName("new_name", "Their new display name")] },
      { type: 1, name: "remove", description: "Take a player off the ladders (their past matches stay)",
        options: [player("pirate", "The player", true)] },
    ],
  },
];
