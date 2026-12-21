# Studio onboarding kit (Phase 4)

**Prepared, not started.** Base Sepolia testnet only. No studio has been contacted; recruiting one waits for the owner's approval.

| File | For |
| --- | --- |
| [QUICKSTART.md](QUICKSTART.md) | Studio developers: account, game, collection, keys and scopes, wallet binding, rewards with idempotency, issuance queue, ownership sync, transfer and reconnect, retries, engines |
| [VAULT.md](VAULT.md) | Item vault walk-through: export and deposit flows with example calls, the tables to keep, rules that keep an item in one place, and a Base Sepolia test plan |
| [CHECKLIST.md](CHECKLIST.md) | Acceptance criteria A1 to A11 for the ROADMAP phase 4 exit, and how integration time is measured |
| [FEEDBACK_TEMPLATE.md](FEEDBACK_TEMPLATE.md) | What the studio sends back |
| [AGENT_PROMPT.md](AGENT_PROMPT.md) | Copy-paste prompt for a studio's AI agent: reads this kit, configures the MCP server, implements the integration against the Studio API |
| [MCP.md](MCP.md) | MCP server guide: environment, client configuration, the 25 tools, resources and safety rules, so a studio's AI agent can connect the game |
| [sample-server/kradan.mjs](sample-server/kradan.mjs) | Reference game-server module (Node), the KRADAN: Frontier pattern |
| [sample-server/schema.sql](sample-server/schema.sql) | Matching SQLite / Cloudflare D1 tables |
| [sample-server/kradan-test.mjs](sample-server/kradan-test.mjs) | Tests against a fake Studio: duplicate-safe retries, lost responses, crash recovery, 429, transfer, reconnect, stale reads |

Engines: any engine through its game server over HTTP; Godot display reads with [kradan_reader.gd](../../kradan_reader.gd). **Unity is postponed by the owner** (compile check not done; noted, not dropped).

SDK and MCP: [kradan-sdk.mjs](../../kradan-sdk.mjs) wraps the Studio HTTP API in Node (studio admin client, game server client, public reads); [kradan-mcp.mjs](../../kradan-mcp.mjs) serves the same API over MCP (stdio) with the docs above as resources, for a studio's AI agent. Both have no dependencies and tests (`sdk-test.mjs`, `kradan-mcp-test.mjs`).

Run the sample tests (no network, no wallet):

    node docs/studio-onboarding/sample-server/kradan-test.mjs

After `npm install` the last test also verifies a real `personal_sign` signature with ethers using a throwaway in-memory key.

## What the KRADAN team does during a pilot

1. Owner approves recruiting one studio (MASTER_PLAN.md: one independent studio of 1 to 20 people with a playable game and an existing inventory).
2. Agree in writing the item, its artwork rights and the game entitlement, and that everything is testnet with no real value.
3. Create nothing on the studio's behalf: the studio registers its own Studio account and holds its own token.
4. Work the issuance queue within the agreed time and log each wait.
5. Watch the Monitoring and receipts card for errors, quota hits and mismatch flags.
6. Record results in STATUS.md with aliases, receipts and measured times.
