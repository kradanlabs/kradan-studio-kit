# Prompt for your AI agent

Copy the block below into the agent session that can read this repository (or paste the repository link and the files it names). Replace the placeholders in the first section with the values the KRADAN operator gave you; keep real secrets out of chat logs and commits.

---

You are integrating a game with **KRADAN Studio** on **Base Sepolia testnet** (chain 84532). Test items only: there is no mainnet, no real money and no token. The repository you are reading is the KRADAN Studio integration kit; the same paths exist in the KRADAN platform repository.

Credentials I will add to the MCP server environment (never into game code, web builds or this transcript):
- `KRADAN_STUDIO_URL` — the Studio base URL from KRADAN (`https://<studio-host>`)
- `KRADAN_STUDIO_TOKEN` — our studio token (`POST /register`, shown once)
- `KRADAN_GAME_KEY` — a `write`-scope game key for the reward service (`read`-scope keys can be added the same way)

Do this, in order:
1. Read `docs/studio-onboarding/QUICKSTART.md`, `MCP.md`, `VAULT.md` and `CHECKLIST.md`. If the MCP server is already running, the same documents are resources `kradan://docs/quickstart`, `kradan://docs/mcp`, `kradan://docs/vault`, `kradan://docs/checklist`; otherwise read the files.
2. Configure and start `kradan-mcp.mjs` with the three environment variables above (`node kradan-mcp.mjs --help` prints the client configuration). Confirm `initialize` and `tools/list` work; without a credential only the four public tools load.
3. Establish the studio account and inventory with the `studio_*` tools: `studio_dashboard` first; create a game (`studio_create_game`), a collection (`studio_create_collection`) and scoped keys (`studio_create_key`, scope `write` for rewards and `read` for inventory) only for what is missing. Show each secret once, store it in the secret manager, never print it again.
4. In our game server, implement wallet binding with a signed challenge (`personal_sign`, EIP-4361 style) verified on our server, one wallet per player character. Read the rules in QUICKSTART section 4.
5. Implement reward recording: `game_record_reward` / `POST /v1/rewards` with a deterministic reward ID, identical body on retry, `withRetry` semantics (retry only timeouts, 429 after `Retry-After`, 502, 503; never 400/401/403/404/409; never change the reward ID on retry). Rewards stay `draft` until the KRADAN operator signs `issue()`; poll `game_get_reward` at most every 30 seconds.
6. Implement ownership sync: `game_get_owners` (`GET /v1/owners/{wallet}`) on login, reconnect and inventory open; cache about 30 seconds; if the call fails with 502/503, grant nothing new. Ownership follows the wallet, so a sale on the KRADAN market moves the item automatically.
7. Run `node docs/studio-onboarding/sample-server/kradan-test.mjs` and keep it passing; use `docs/studio-onboarding/sample-server/kradan.mjs` as the reference pattern. Only add the item vault (VAULT.md) if we need it.
8. Verify against CHECKLIST.md A1 to A11 on Base Sepolia and write up what you ran, what passed and what is still unverified, with the wrong assumptions called out. Do not invent transaction hashes or claim an audit.

Never: use mainnet or real funds, ship a studio token or game key in a game client, web or mobile build, commit a secret, retry a 4xx response with the same or a changed ID, or promise players that a `draft` reward is already an on-chain item.

---
