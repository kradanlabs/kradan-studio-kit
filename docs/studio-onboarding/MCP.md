# KRADAN Studio MCP server

**Base Sepolia testnet only · test items, no real money.** `kradan-mcp.mjs` wraps the hosted KRADAN Studio HTTP API as a [Model Context Protocol](https://modelcontextprotocol.io) server (stdio transport, JSON-RPC 2.0, one message per line, Node 22 or 24, no dependencies). A studio's developer or AI agent can then register the studio, create a game, collection and keys, record rewards, follow issuance and ownership sync, use the item vault, and read the public market catalog without hand-writing HTTP calls.

It is a thin client: every call goes to the same Studio API and rules described in [QUICKSTART.md](QUICKSTART.md). The SDK behind it is `kradan-sdk.mjs`. No Studio host or credential is stored in this repository: the operator gives you the base URL (`https://<studio-host>`) and the studio creates its own token and keys. A copy-paste prompt for the studio's AI agent is in [AGENT_PROMPT.md](AGENT_PROMPT.md).

## Configure

| Environment variable | Required | Enables | Notes |
| --- | --- | --- | --- |
| `KRADAN_STUDIO_URL` | yes | everything | Studio base URL: the `https://<studio-host>` from your onboarding. Plain HTTP only on loopback. |
| `KRADAN_STUDIO_TOKEN` | no | `studio_*` tools | The studio token from `POST /register` (or the dashboard). Controls every game in the studio. |
| `KRADAN_GAME_KEY` | no | `game_*` and `vault_*` tools | A game key (`write` scope for the reward service, `read` scope for inventory sync). Add both keys to run rewards and reads side by side. |

Without a token or key only the four public tools load (`register_studio`, `recover_studio`, `get_catalog`, `get_item`). A malformed token or key stops the server at startup (`KRADAN MCP: …` on stderr) instead of hiding the tools.

Example stdio client configuration (Claude Desktop, Cursor and other MCP clients that accept an `mcpServers` block):

```json
{
  "mcpServers": {
    "kradan": {
      "command": "node",
      "args": ["C:/path/to/kradan-mcp.mjs"],
      "env": {
        "KRADAN_STUDIO_URL": "https://<studio-host>",
        "KRADAN_STUDIO_TOKEN": "<studio token>",
        "KRADAN_GAME_KEY": "<game key>"
      }
    }
  }
}
```

Keep the token and keys in your secret manager and let the client environment reference them; do not commit a client config that contains them. `node kradan-mcp.mjs --help` prints the same configuration.

## Tools

Public (no credential):

| Tool | Does |
| --- | --- |
| `register_studio` | `POST /register {name}` → `{token, recovery}`, shown once (IP rate limit, 10 per hour by default) |
| `recover_studio` | `POST /recover {recovery}` → new `{token, recovery}`; the old ones stop at once |
| `get_catalog` | `GET /v1/catalog`: issued items on the shared markets with live owner, price, revision, listed flag, metadata and the 95/3/2 fee split |
| `get_item` | `GET /v1/items/{id}[?market=v1\|v2\|address]`: public state of one item; `null` when unknown |

Studio account (`KRADAN_STUDIO_TOKEN`):

| Tool | Does |
| --- | --- |
| `studio_dashboard` | `GET /dashboard`: games, collections, rewards with issue calldata, receipts, vault requests and alerts |
| `studio_create_game` | `POST /games {name}` → `{id}` |
| `studio_create_collection` | `POST /collections {game, name}` → `{id}` |
| `studio_create_key` | `POST /keys {game, scope, label?, rpm?, daily?}` → scoped key (`api` shown once) |
| `studio_list_keys` | `GET /keys`: keys without secrets, default limits and scopes |
| `studio_revoke_key` | `POST /keys/revoke {game, id}` |
| `studio_rotate_game_key` | `POST /rotate {game}` → new full key (shown once); scoped keys are unaffected |
| `studio_revoke_game_key` | `POST /revoke {game}` |
| `studio_set_contract` | `POST /contract {game, contract}`: point a game at its own verified Base Sepolia deployment |
| `studio_rotate_token` | `POST /v1/studio/rotate` → new studio token and recovery code, shown once |
| `studio_new_recovery` | `POST /v1/studio/recovery` → new recovery code, same token |
| `studio_vault_return` | `POST /vault/return {collection, item_id, deposit_tx, nonce?}`: return an uncredited deposit |

Game server (`KRADAN_GAME_KEY`, `write` scope for `game_record_reward`, `vault_credit`, `vault_release`, `vault_return`; `read` for the rest):

| Tool | Does |
| --- | --- |
| `game_record_reward` | `POST /v1/rewards {collection, player, reward, uri?}`: record one reward (idempotent per reward ID); returns `item_id`, `contract`, `state: draft` and the `issue` calldata for the KRADAN operator |
| `game_get_reward` | `GET /v1/rewards/{reward}`: `state` `draft` / `pending` / `issued`, plus owner, price and revision |
| `game_get_owners` | `GET /v1/owners/{wallet}`: this game's issued items the wallet holds now |
| `vault_deposits` | `GET /v1/vault/deposits?wallet=` |
| `vault_credit` | `POST /v1/vault/credit {collection, item_id, deposit_tx, wallet, nonce?}` |
| `vault_release` | `POST /v1/vault/release {collection, item_id, deposit_tx, player, nonce?}` |
| `vault_return` | `POST /v1/vault/return {collection, item_id, deposit_tx, nonce?}` |
| `vault_released` | `GET /v1/vault/released[?wallet=]` |
| `vault_status` | `GET /v1/vault/status?collection=&item_id=&deposit_tx=[&nonce=]` |

## Resources

The onboarding documents are also served as MCP resources so the agent can read them without filesystem access:

| URI | Document |
| --- | --- |
| `kradan://docs/quickstart` | [QUICKSTART.md](QUICKSTART.md) |
| `kradan://docs/mcp` | this page |
| `kradan://docs/checklist` | [CHECKLIST.md](CHECKLIST.md) |
| `kradan://docs/vault` | [VAULT.md](VAULT.md) |
| `kradan://docs/feedback` | [FEEDBACK_TEMPLATE.md](FEEDBACK_TEMPLATE.md) |

## What the agent must not get wrong

* **Secrets are shown once.** `register_studio`, `studio_create_key`, `studio_rotate_game_key`, `studio_rotate_token`, `studio_new_recovery` and `recover_studio` return credentials once. Store them in a secret manager; if the result sits in an agent transcript, treat it as exposed and rotate (`studio_rotate_token` or `studio_rotate_game_key`). Never put a studio token or game key in a game client, web build or mobile app.
* **Recording a reward mints nothing.** The Studio records the reward; a KRADAN operator signs `issue` from the issuance queue in their own wallet. In the pilot this is manual, so expect a wait. Poll `game_get_reward` no more than every 30 seconds.
* **Reward IDs are stable.** Derive one ID from facts that never change (`<game>-<kind>-<player account>`); retry timeouts, 429 and 5xx with the exact same body; never retry 400, 401, 403, 404 or 409, and never invent a new ID for the same award.
* **Ownership comes from the chain.** Sync with `game_get_owners` on login, reconnect and inventory open; cache about 30 seconds keyed by wallet. A failed read is unknown ownership: keep the last known state and grant nothing new from it.
* **One item, one place.** An item is either in the game or in the vault. Credit a deposit once in your own database first, then call `vault_credit`; a release is done when `vault_status` or `vault_released` shows `released`, not when a wallet holds the token.
* **Errors.** Tool failures come back as MCP tool results with `isError: true` and a `KRADAN Studio error (HTTP n): …` line. `429`, `502` and `503` are retryable with the same payload (honour `Retry-After`); everything else is not.
* **Testnet only.** Base Sepolia, test items, no real money, no token. Do not put real value behind an item during the pilot.

## Try it

```sh
node kradan-mcp.mjs --help     # configuration and MCP client example
node kradan-mcp-test.mjs       # protocol, tool filtering, calls and resources against a local Studio (repo test)
```
