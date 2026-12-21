# KRADAN Studio integration kit

Connect a game to the hosted KRADAN Studio on Base Sepolia testnet (chain 84532). Test items only: no mainnet, no real money, no token.

- [docs/studio-onboarding/QUICKSTART.md](docs/studio-onboarding/QUICKSTART.md) — end-to-end guide: studio account, game, collection, keys, wallet binding, rewards, issuance queue, ownership sync, retries, engines, SDK and MCP
- [docs/studio-onboarding/MCP.md](docs/studio-onboarding/MCP.md) — run the MCP server so an AI agent can connect a game
- [docs/studio-onboarding/CHECKLIST.md](docs/studio-onboarding/CHECKLIST.md) — acceptance criteria A1 to A11 and how integration time is measured
- [docs/studio-onboarding/VAULT.md](docs/studio-onboarding/VAULT.md) — item vault: deposits, credits, releases and returns
- [docs/studio-onboarding/FEEDBACK_TEMPLATE.md](docs/studio-onboarding/FEEDBACK_TEMPLATE.md) — what to send back after the pilot

Layout:

- `kradan-sdk.mjs` — dependency-free Node SDK: `createStudioAdmin` (studio token), `createStudioClient` (game key), public reads, `withRetry`
- `kradan-mcp.mjs` — zero-dependency stdio MCP server; `node kradan-mcp.mjs --help`
- `kradan_reader.gd` — Godot 4 display reader for public item state
- `KradanReader.cs` — Unity (postponed, not compile-checked; Unity games integrate through their game server over HTTP)
- `docs/studio-onboarding/sample-server/` — reference game-server module, SQLite schema and tests

Check the sample server (no network, no wallet):

    node docs/studio-onboarding/sample-server/kradan-test.mjs

Keep the studio token and game keys only on your server or agent host, in a secret manager. Never ship them in a game client, web build or mobile app.
