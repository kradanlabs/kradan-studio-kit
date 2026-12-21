# KRADAN Studio quickstart for game studios

**Phase 4 kit · KRADAN 1.0.0 · Base Sepolia testnet only · test items, no real money**

This guide takes one external studio from nothing to one working entitlement: a player earns an item in your game, the item is issued on Base Sepolia, it can be sold on the KRADAN market, and your game follows the item to its new holder. It describes the hosted KRADAN Studio exactly as it runs in 1.0.0. The reference integration is KRADAN: Frontier; [sample-server/kradan.mjs](sample-server/kradan.mjs) is the same pattern as a small, tested module.

Nothing here involves mainnet, real money or a token. Do not put real value behind an item during the pilot.

Use with [CHECKLIST.md](CHECKLIST.md) (acceptance criteria and how integration time is measured) and send [FEEDBACK_TEMPLATE.md](FEEDBACK_TEMPLATE.md) when you finish or stop.

## How it fits together

```
player client ──(sign-in, signed wallet challenge)──> YOUR GAME SERVER ──(game key, HTTPS)──> KRADAN Studio API
                                                         │                                       │
                                                         │  reads ownership                      │ issuance queue
                                                         ▼                                       ▼
                                              in-game entitlement              KRADAN operator signs issue() in a wallet
                                                                                                 │
                                                       KRADAN market page  <── Base Sepolia market contract (ERC-1155)
```

* Your **game server** is the only component that talks to the Studio with a key. Never ship a key in a game client, web build or mobile app.
* The Studio **records** rewards. Recording mints nothing. The KRADAN **operator** issues each item on-chain from the Studio's issuance queue, signing in their own wallet. In the pilot this is a manual step with a human in the loop, so allow for a delay between reward and item.
* **Ownership comes from the chain.** The Studio reads holders from the market contract, so a sale on the market moves the entitlement to the buyer on your next sync.
* Players keep their own wallets. KRADAN holds no player keys and your server holds none either.

## 0. Before you start

| You need | Notes |
| --- | --- |
| A trusted game server with HTTPS | Node 22 or 24 for the sample; any language works over HTTP. |
| A secret manager | For the studio token and game keys (Cloudflare secrets, Vault, a cloud KMS, or at minimum a password manager). |
| The Studio base URL | Given to you by the KRADAN operator during onboarding (request a pilot slot at https://github.com/kradanlabs/kradan-studio-kit/issues), for example `https://<studio-host>`. All examples use `$STUDIO`. |
| A player sign-in system | Wallet linking is attached to your own account system. |
| Test wallets on Base Sepolia (chain 84532) | MetaMask, Rabby or Coinbase Wallet. Test ETH for gas; Circle test USDC for buying. Never use a wallet that holds real funds. |

Start a timer when you begin step 1 and log each step as described in [CHECKLIST.md](CHECKLIST.md#measuring-integration-time).

## 1. Studio account

Create the studio once. The token and a recovery code are shown **once**; store both in your secret manager. If the token is lost, `POST /recover {"recovery":"..."}` with the recovery code gives a new token and a new code; `POST /v1/studio/rotate` replaces both while signed in (the old token and code stop at once, games and keys stay).

```sh
curl -sS "$STUDIO/register" -H 'Content-Type: application/json' -d '{"name":"Example Studio"}'
# 201 {"token":"<64 hex characters>","recovery":"<64 hex characters>"}
export STUDIO_TOKEN=...   # from your secret manager, never from shell history
```

You can also do steps 1 to 4 in the Studio dashboard at `$STUDIO/`. The studio token controls every game in the studio; keep it off game servers.

## 2. Game

```sh
curl -sS "$STUDIO/games" -H "Authorization: Bearer $STUDIO_TOKEN" -H 'Content-Type: application/json' -d '{"name":"Example Quest"}'
# 201 {"id":"<game uuid>"}
```

Names are 1 to 48 letters, digits, spaces, `.`, `_` or `-`.

## 3. Collection

One collection per kind of item is a good start (for example "Founder relics").

```sh
curl -sS "$STUDIO/collections" -H "Authorization: Bearer $STUDIO_TOKEN" -H 'Content-Type: application/json' \
  -d '{"game":"<game uuid>","name":"Founder relics"}'
# 201 {"id":"<collection uuid>"}
```

By default your game uses the shared KRADAN market V2 on Base Sepolia (`0x46cf1afe72b4d42cb044ea0dadb13753d6bf0a8b`), with item IDs from 2000. Items issued earlier stay on market V1 (`0x13433757350025266509a16fce36e751eed925be`); `GET /v1/items/{id}` finds either (add `?market=v1` or `?market=v2` to choose). A game can point at its own verified Base Sepolia deployment with `POST /contract {"game","contract"}`; rewards keep the contract they were recorded with.

## 4. Keys and scopes

| Key | How to get it | Allows | Use on |
| --- | --- | --- | --- |
| Full game key | `POST /rotate {"game"}` or **Generate key** | read and write | Only if you run one service |
| Scoped write key | `POST /keys {"game","scope":"write","label":"rewards"}` | `POST /v1/rewards` plus reads | The service that grants rewards |
| Scoped read key | `POST /keys {"game","scope":"read","label":"inventory"}` | `GET /v1/rewards/{id}`, `GET /v1/owners/{wallet}` | Inventory and login sync |

```sh
curl -sS "$STUDIO/keys" -H "Authorization: Bearer $STUDIO_TOKEN" -H 'Content-Type: application/json' \
  -d '{"game":"<game uuid>","scope":"write","label":"rewards","rpm":300,"daily":1000}'
# 201 {"id":"<key id>","api":"<64 hex characters, shown once>","scope":"write","rpm":300,"daily":1000}
```

* Limits per key: `rpm` requests per minute (default 300, up to 6,000 on a scoped key) and `daily` newly recorded rewards per day (default 1,000, up to 100,000). Identical retries of an existing reward do not count. Over a limit the API answers **429 with `Retry-After`**.
* Up to 10 active scoped keys per game. `GET /keys` lists them without secrets. `POST /keys/revoke {"game","id"}` stops one immediately. `POST /rotate` replaces the full key immediately; `POST /revoke` removes it.
* A wrong scope answers 403. A revoked or unknown key answers 401.

## 5. Wallet binding by signed challenge

Bind each player account to one wallet before recording rewards for it. Your server verifies the signature itself; never trust an address sent by the client.

1. The signed-in client sends the wallet address. The server creates a single-use challenge (16 random bytes, 10-minute expiry) and returns the exact text to sign. Frontier uses EIP-4361 style text that names your domain, the URI, chain ID 84532 and the nonce, and says that signing moves no funds.
2. The wallet signs it with `personal_sign`. The client returns the nonce and signature.
3. The server recovers the signer, checks that it equals the challenged address, that the challenge is unused, unexpired, belongs to this player and was issued for this site, then in one transaction consumes the challenge and inserts the link.
4. One wallet per character and one character per wallet. Unlinking is a separate, explicit action.

See `walletChallenge`, `walletLink` and `walletUnlink` in [sample-server/kradan.mjs](sample-server/kradan.mjs) and the tables in [sample-server/schema.sql](sample-server/schema.sql).

## 6. Reward API with idempotency

```sh
curl -sS "$STUDIO/v1/rewards" -H "Authorization: Bearer $GAME_KEY" -H 'Content-Type: application/json' \
  -d '{"collection":"<collection uuid>","player":"0x<linked wallet>","reward":"examplequest-founder-<player id>"}'
```

| Field | Rule |
| --- | --- |
| `collection` | A collection of the key's game, else 404 |
| `player` | The player's linked wallet, a non-zero 0x address |
| `reward` | Your stable, unique ID for this award: 1 to 80 of `A-Z a-z 0-9 _ . -` |
| `uri` (optional) | `https://` or `ipfs://`, at most 300 characters. Without it the Studio stores a small JSON `data:` URI naming the collection |

The request body is at most 2,048 bytes. Responses:

| Status | Meaning | What your server does |
| --- | --- | --- |
| 201 | Recorded. Body has `item_id` (allocated per contract from 1000), `contract`, `uri`, `state: "draft"` and `issue` (the exact `issue(address,uint256,string)` calldata for the operator) | Store `item_id` and `contract`, mark the claim pending |
| 200 | Identical retry of an existing reward; same body as the first time | Same as 201 |
| 409 | The same reward ID was used with a different collection, wallet or uri | Stop. Do not invent a new ID. Investigate (usually a relinked wallet or a bug) |
| 404 | Collection not in this game | Fix configuration |
| 429 | Rate limit or daily quota | Retry after `Retry-After` seconds |
| 401 / 403 | Key revoked, rotated or wrong scope | Fix the key; do not retry blindly |
| 502 / 503 / timeout | Network or chain unavailable; the reward may or may not be recorded | Retry with the **same** body |

**Make the reward ID deterministic.** Derive it from facts that never change, such as game, award kind and your player account ID (`examplequest-founder-<player id>`). Write your own claim row **before** calling the Studio, so a crash or timeout resumes with the same ID. Frontier does exactly this; see `claimReward` in the sample.

## 7. Issuance queue

Recording a reward puts it in the Studio's issuance queue. The KRADAN operator connects the operator wallet on Base Sepolia in the Studio dashboard and signs `issue` for each queued reward. The dashboard checks chain 84532 and that the connected account is the contract's operator before asking the wallet. Your server does nothing here except wait; poll `GET /v1/rewards/{reward}` no more than every 30 seconds.

During the pilot, agree with the KRADAN operator how quickly the queue is worked (for example within one working day) and record each wait in the checklist. The Studio's receipt watcher records the issue transaction within about five minutes of the chain.

## 8. Ownership sync

| Call | Returns |
| --- | --- |
| `GET /v1/rewards/{reward}` | `state`: `draft` (no item ID), `pending` (recorded, not on-chain yet) or `issued`, plus `owner`, `priceUnits` (0 = not listed, USDC has 6 decimals), `revision` and `block`, all read at one block |
| `GET /v1/owners/{wallet}` | `{"wallet","items":[{"reward","collection","item_id","contract","priceUnits","revision","block"}]}`: this game's issued items the wallet holds **now** |

* Sync on login, on reconnect and when the player opens the inventory. Cache for about 30 seconds (Frontier's `HOLDINGS_TTL`) and key the cache by wallet.
* A listed item is still held by the seller until it sells. Decide whether a listed item keeps working in game; Frontier keeps it working.
* **502 means unknown ownership.** Keep the last known state, show it as stale, retry with backoff, and never grant a new entitlement on a failed read.

## 9. Transfer and reconnect handling

| Event | What happens | Your server |
| --- | --- | --- |
| Item sold or transferred to another wallet | Contract moves the holder; the Studio reads the new holder | Next sync removes the entitlement from the seller and grants it to whichever of your players has the buyer's wallet linked |
| Buyer is not one of your players | The item sits in a wallet you do not know | Nothing; it works when that wallet is linked to an account |
| Player unlinks and links another wallet | Holdings follow the wallet, not the account | Drop cached holdings for the old wallet; sync the new one |
| Player relinks before the item is issued | The reward stays bound to the wallet it was recorded with; the item is issued there | Show the original wallet in the claim; a retry with the new wallet would be a 409 |
| Client disconnects mid-claim | Your claim row stays `requested` | Resume with the same reward ID on the next request |
| Studio key rotated or revoked | 401 on every call | Load the new key from the secret manager; no data is lost |

## 9b. Item vault (Base Sepolia, optional)

Step-by-step walk-through with example calls and a test plan: [VAULT.md](VAULT.md).

The item vault keeps an item in one place at a time: in the game **or** on chain. A player sends the NFT into the vault with a normal ERC-1155 `safeTransferFrom(holder, vault, id, 1, "")`; your server credits the item in game once. To go back to the market, your server removes the item in game and asks for a release; the operator signs `release(collection, id, nonce)`, which can only return the token to the wallet that deposited it.

Every deposit gets a **nonce**: a global number that only grows (1, 2, 3, …), carried in the vault's `Deposited` and `Released` events. It names one deposit. `release` reverts unless the nonce is the current deposit's, so a stale release request can never return a later deposit of the same token. Keep the nonce (or the `deposit_tx`) with your credit row.

The vault is switched on for Base Sepolia, so `/v1/vault/*` routes answer normally. A Studio that is not configured yet (for example a new deployment) answers **503 `{"error":"Vault not configured"}`** on every `/v1/vault/*` route: hide vault actions while you get 503.

An **entry** below is `{"collection","item_id","owner","nonce","deposit_tx","deposit_log","deposit_block","reward","collection_id","uri"}`. `collection` is the market contract, `owner` the depositor; `reward` and `collection_id` are your own IDs from `POST /v1/rewards`. A deposit is named in requests by `collection`, `item_id` and `deposit_tx`; `nonce` is optional (it only tells apart two deposits of one token in one transaction, which the vault does not produce).

| Request | Key scope | Answer |
| --- | --- | --- |
| `GET /v1/vault/deposits?wallet=0x…` | read | `{"vault","wallet","synced_block","deposits":[entry…]}`: this game's deposits by the wallet that are still in the vault, not credited and not being returned (up to 100, oldest first). |
| `POST /v1/vault/credit {"collection","item_id","deposit_tx","wallet"[,"nonce"]}` | write | 200 `{…entry,"state":"deposited","credited":<ms>,"already":false}`; a repeat answers 200 with `"already":true` (also after the token left the vault). `wallet` is the player's linked wallet and must be the depositor. 404 not your item or deposit; 409 `Wallet is not the depositor`, `Item is not in the vault` (released, or a later deposit of the token exists) or `Return requested`. |
| `POST /v1/vault/release {"collection","item_id","deposit_tx","player"[,"nonce"]}` | write | 200 `{…entry,"state","credited","release_requested":<ms>,"already":false,"release":{"to":"<vault>","data":"0xf297be66…","chainId":84532}}` (`data` is `release(collection, id, nonce)`); a repeat returns the same request with `"already":true`. 409 `Deposit not credited`, `Player is not the depositor`, `Newer deposit exists` or `Item is not in the vault`; 404 not your item or deposit. |
| `POST /v1/vault/return {"collection","item_id","deposit_tx"[,"nonce"]}` | write | For a deposit your game cannot use. 200 `{…entry,"state":"deposited","credited":null,"return_requested":<ms>,"return_by":"game","already":false,"release":{…}}`; repeats answer `"already":true`. Only before a credit: 409 `Deposit credited` or `Item is not in the vault`; 404 not your item or deposit. After a return request the deposit can no longer be credited. |
| `GET /v1/vault/released[?wallet=0x…]` | read | `{"vault","wallet","synced_block","released":[{…entry,"state":"released","credited","release_tx","release_block","requested","unexpected"}]}`: this game's deposits that left the vault, newest first (up to 100). `requested` is `"release"`, `"return"` or `null`; `unexpected` is true when no release or return was requested. |
| `GET /v1/vault/status?collection=…&item_id=…&deposit_tx=…[&nonce=…]` | read | One deposit of your item: `{"collection","item_id","deposit_tx","deposit_log","state","owner","nonce","current","credited","release_requested","return_requested","release_tx","release_block","unexpected_release"}`. `current` is false once a later deposit of the token exists (the deposit has left the vault even if its release is not recorded yet). 404 not your item or deposit. |
| `GET /v1/vault/items/{collection}/{id}` | none (public) | `{"vault","collection","item_id","depositor","deposited_at","nonce","block"}` read from the vault contract; `depositor` and `nonce` are null when the vault does not hold the item. 502 if the chain cannot be read. |

* `item_id` and `nonce` may be JSON integers or decimal strings; addresses and hashes are case-insensitive.
* **Credit:** credit in your own database first, in one transaction with a unique key on `(collection, item_id, deposit_tx)` (or the nonce), then call `POST /v1/vault/credit` with the linked `wallet`. A failed call can be repeated safely. Credit, release and return requests count against the key's daily write quota (identical repeats do not).
* **Export (release):** remove the item in game, then `POST /v1/vault/release` for the deposit you credited. The request appears in the Studio dashboard's Vault list; the operator signs it in their own wallet after the page checks chain 84532, the vault's `OPERATOR_ROLE`, the depositor and `depositNonce`. Mark the export done when `GET /v1/vault/released` lists that deposit (match `nonce` or `deposit_tx`) or `GET /v1/vault/status` answers `"state":"released"`, not when the wallet holds the token: the player may sell or move it right away.
* **Unusable deposits (return):** if your game cannot use a deposited item (for example an item type it does not support), do not credit it; call `POST /v1/vault/return` once and tell the player the studio will return it to their wallet. The studio can also request a return from the dashboard for any uncredited deposit of its own games.
* **Unexpected releases:** a release that nobody requested (signed outside the queue, or a depositor using the vault's emergency exit) shows in `GET /v1/vault/released` with `"unexpected":true`, in the dashboard and as a `vault_unexpected_release` warn event. If you had credited that deposit, flag the player's in-game item for review.
* Deposits show up within about a minute: a deposits read catches up one log window when the watcher is idle, and the cron watcher runs every 5 minutes. Vault events count once they have the watcher's confirmations (10 blocks by default), also through `POST /receipt {"tx"}`, which records a deposit older than the watcher's start (and leaves a newer one to the watcher, reported as `vault_pending`).
* **Operator setup:** after deploying KradanVault, fill in both constants in vault.mjs together: `VAULT` (the vault address) and `VAULT_FROM_BLOCK` (the block of the deployment transaction), then rebuild and paste the Worker. Without `VAULT_FROM_BLOCK` the watcher can only scan about one day back and raises a `vault_start_unknown` warn event.

## 10. Retries

Retry only what is safe with the identical request: timeouts, 502, 503 and 429 (after `Retry-After`). Use exponential backoff with jitter, for example 0.5 s, 1 s, 2 s, then give up and let the next player action resume. Never retry 400, 401, 403, 404 or 409 automatically, and never change the reward ID on a retry. `withRetry` in the SDK implements this (re-exported by the sample).

## 11. Engines

* **Any engine over HTTP.** All Studio calls are plain HTTPS with JSON. Game clients call **your** server; your server calls the Studio.
* **Godot 4.** [kradan_reader.gd](../../kradan_reader.gd) reads public item state from `GET /v1/items/{id}` for display (owner, price, revision). It was validated headless with Godot 4.8. Use it for display only; entitlement decisions stay on your server.
* **Unity: postponed by the owner.** [KradanReader.cs](../../KradanReader.cs) exists, but the Unity compile check has not been done and is postponed by the owner (noted, not dropped). Unity is not supported in this kit until that check passes. A Unity game can still integrate today through its own game server over HTTP as above.
* **Public reads without a key:** `GET /v1/items/{id}` and `GET /v1/catalog` (the player market list). Treat 502 as unknown and retry.

## 12. Before you call it done

Run the acceptance tests in [CHECKLIST.md](CHECKLIST.md) on Base Sepolia, then send the filled [FEEDBACK_TEMPLATE.md](FEEDBACK_TEMPLATE.md). Keep wallet addresses of real people, keys and tokens out of anything you send.

## 13. SDK and MCP

* **SDK.** [kradan-sdk.mjs](../../kradan-sdk.mjs) is a dependency-free Node module for the Studio API: `createStudioAdmin` (studio token: dashboard, games, collections, keys, rotation, vault return), `createStudioClient` (game key: rewards, ownership sync, item vault), `registerStudio`, `recoverStudio`, `getItem`, `getCatalog`, `withRetry`, `KradanError`, `CHAIN_ID`, `REWARD_ID`. `withRetry` retries only timeouts, 429 (honouring `Retry-After`), 502 and 503 with the identical request, never 400/401/403/404/409. The sample server imports it, and `sdk-test.mjs` covers it against a local Studio.
* **MCP server.** [kradan-mcp.mjs](../../kradan-mcp.mjs) exposes the same API as a stdio MCP server (JSON-RPC 2.0, no dependencies, Node 22 or 24) so a studio's AI agent can connect the game: 25 tools in three groups — public (`register_studio`, `recover_studio`, `get_catalog`, `get_item`), `studio_*` with `KRADAN_STUDIO_TOKEN`, and `game_*` / `vault_*` with `KRADAN_GAME_KEY` — plus the onboarding documents as `kradan://docs/...` resources. Configuration, tool list and safety rules: [MCP.md](MCP.md). `kradan-mcp-test.mjs` covers protocol, tool filtering and calls against a local Studio.
* **Credentials stay on the server.** `register_studio`, key creation and rotation return secrets once; store them in a secret manager. A studio token, game key or recovery code never goes into a game client, web build or mobile app. If an agent transcript shows a secret, rotate it (`POST /v1/studio/rotate` or `POST /rotate`).
