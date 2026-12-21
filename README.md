# KRADAN Studio integration kit

Connect a game to the hosted KRADAN Studio on Base Sepolia testnet (chain 84532). Test items only: no mainnet, no real money, no token.

## Start here

1. **Ask the KRADAN operator for your Studio base URL and pilot slot.** The Studio host, studio token and game keys are handed over during onboarding and are not in this repository. To request a slot, open an issue here with your studio name, game, engine and country: https://github.com/kradanlabs/kradan-studio-kit/issues
2. **Read [docs/studio-onboarding/QUICKSTART.md](docs/studio-onboarding/QUICKSTART.md)** sections 0 to 1. They list what you need and how to create the studio account with the base URL (`POST /register` gives a token and a recovery code, shown once).
3. **Connecting with an AI agent:** give the agent [docs/studio-onboarding/AGENT_PROMPT.md](docs/studio-onboarding/AGENT_PROMPT.md) and [MCP.md](docs/studio-onboarding/MCP.md); it runs `kradan-mcp.mjs` with `KRADAN_STUDIO_URL`, `KRADAN_STUDIO_TOKEN` and `KRADAN_GAME_KEY` and reads the rest of the docs from the `kradan://docs/...` resources.
4. **Connecting by hand:** the same API over HTTPS with `kradan-sdk.mjs` or plain HTTP calls; start from the sample server in `docs/studio-onboarding/sample-server/`.
5. Finish with [CHECKLIST.md](docs/studio-onboarding/CHECKLIST.md) (acceptance criteria A1 to A11) and send [FEEDBACK_TEMPLATE.md](docs/studio-onboarding/FEEDBACK_TEMPLATE.md).

- [docs/studio-onboarding/QUICKSTART.md](docs/studio-onboarding/QUICKSTART.md) — end-to-end guide: studio account, game, collection, keys, wallet binding, rewards, issuance queue, ownership sync, retries, engines, SDK and MCP
- [docs/studio-onboarding/AGENT_PROMPT.md](docs/studio-onboarding/AGENT_PROMPT.md) — copy-paste prompt for a studio's AI agent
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
