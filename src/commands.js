// The slash commands. If you change anything here, raise COMMANDS_VERSION by one
// so the bot sends the new version to Discord (it checks every 5 minutes).

export const COMMANDS_VERSION = "2";

const GUILD_ONLY = { contexts: [0], integration_types: [0] }; // servers only, not DMs
const MANAGERS_ONLY = String(1 << 5); // only shown to people who can Manage Server

const result = (team) => ({
  type: 3, name: "result", description: "How it went", required: true,
  choices: [
    { name: team ? "My team won" : "I won", value: "won" },
    { name: team ? "My team lost" : "I lost", value: "lost" },
  ],
});
const user = (name, description, required = false) => ({ type: 6, name, description, required });
const pirateName = (name, description) => ({ type: 3, name, description, required: true, min_length: 2, max_length: 20 });

export const COMMANDS = [
  {
    name: "cadesim",
    description: "The alliance Cadesim ladder",
    type: 1,
    ...GUILD_ONLY,
    options: [
      { type: 1, name: "register", description: "Join the ladder (or change your pirate name)",
        options: [pirateName("pirate", "Your pirate's name in Puzzle Pirates")] },
      { type: 1, name: "challenge", description: "Challenge someone to a duel",
        options: [user("opponent", "Who you're challenging", true)] },
      { type: 1, name: "queue", description: "Look for a duel: anyone on the ladder can take it (open for 1 hour)" },
      { type: 1, name: "duel", description: "Report a 1v1 result",
        options: [user("opponent", "Who you fought", true), result(false)] },
      { type: 1, name: "team", description: "Report a team battle (same number of players on each side)",
        options: [
          result(true),
          user("opponent1", "Someone on the other team", true),
          user("teammate1", "Someone on your team"),
          user("teammate2", "Someone on your team"),
          user("teammate3", "Someone on your team"),
          user("opponent2", "Someone on the other team"),
          user("opponent3", "Someone on the other team"),
          user("opponent4", "Someone on the other team"),
        ] },
      { type: 1, name: "ladder", description: "Show the leaderboard",
        options: [
          { type: 3, name: "scope", description: "The whole alliance, or only this server (alliance if you leave it out)",
            choices: [{ name: "Alliance", value: "alliance" }, { name: "This server", value: "server" }] },
          { type: 3, name: "mode", description: "Duels or team battles (duels if you leave it out)",
            choices: [{ name: "Duels", value: "duel" }, { name: "Team battles", value: "team" }] },
        ] },
      { type: 1, name: "stats", description: "A pirate's ratings and record",
        options: [user("pirate", "Who to look up (you if you leave it out)")] },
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
    description: "Manage this server's pirates on the ladder",
    type: 1,
    ...GUILD_ONLY,
    default_member_permissions: MANAGERS_ONLY,
    options: [
      { type: 1, name: "rename", description: "Change a pirate's name",
        options: [
          { ...pirateName("pirate", "The pirate (start typing to search)"), autocomplete: true },
          pirateName("new_name", "Their new pirate name"),
        ] },
      { type: 1, name: "remove", description: "Take a pirate off the ladders and free their name (their past matches stay)",
        options: [{ ...pirateName("pirate", "The pirate (start typing to search)"), autocomplete: true }] },
    ],
  },
];
