# Item vault integration guide for game studios

Base Sepolia testnet only (chain 84532). Test items, no real value. This guide walks a game server through the KRADAN item vault end to end. The API reference is [QUICKSTART.md section 9b](QUICKSTART.md#9b-item-vault-base-sepolia-optional); KRADAN: Frontier is the reference game (`server/vault.mjs` in the frontier repository).

## What the vault guarantees

An item lives in **one place at a time**: in your game, or on chain as an NFT the player can sell on the KRADAN Market. Never both.

| Direction | What the player does | What your server does | What happens on chain |
| --- | --- | --- | --- |
| Game -> Market (export) | Presses "Send to Market" | Removes the item in game, then asks the Studio for an NFT (new item) or a release (item that came from the vault) | Operator signs `issue(...)` on the market, or `release(collection, id, nonce)` on the vault |
| Market -> Game (deposit) | Sends the NFT into the vault from their wallet | Credits the item once, then confirms to the Studio | The vault holds the token and records the depositor and a nonce |

The vault contract (`KradanVault.sol`) only ever returns a token to the wallet that deposited it. Nobody, including the KRADAN admin and operator, can send a held token anywhere else. Every deposit gets a nonce; a release must name it, so an old release request can never return a newer deposit.

## Before you start

* A Studio account, a game, a collection and keys, as in [QUICKSTART.md](QUICKSTART.md) steps 1 to 5. Players must have a linked wallet (step 5).
* A **write** key on the service that changes inventories, and a **read** key where you only read.
* The vault is configured on the KRADAN Studio for Base Sepolia. If a Studio is not configured yet, every `/v1/vault/*` route answers **503 `{"error":"Vault not configured"}`**: hide all vault buttons while you get 503.
* Decide which items can go to the vault. Good candidates are unique, non-stackable items (weapons, tools, armour). Consumables and stackables are better kept in game. Collectibles that the game only displays can stay read-only from chain.

```sh
export STUDIO=https://<studio-host>      # from the KRADAN operator
export GAME_WRITE=...                     # scoped write key, from your secret manager
export GAME_READ=...                      # scoped read key
```

## Database: three tables

Keep these in your own database. Frontier's versions are in `drizzle/0009_vault.sql`.

| Table | Key | Purpose |
| --- | --- | --- |
| `vault_exports` | your export ID | One row per "Send to Market". Never deleted. States: `pending` -> `requested` -> `onchain`, or `failed` |
| `vault_credits` | `(collection, item_id, deposit_tx)` unique | One row per deposit you credited. Stores the player, wallet, item, nonce, whether the Studio confirmed it, and `revoked` |
| `vault_returns` | `(collection, item_id, deposit_tx)` unique | Deposits you could not use and asked to send back |

The unique keys are what make crediting safe to repeat.

## 1. Export: game -> market

**One transaction, then the Studio call.** In a single database transaction, remove the item from the player's inventory and insert a `vault_exports` row (`pending`). Only then call the Studio. If the call fails, the export stays `pending` and is retried; the item never comes back silently.

### 1a. Item that has never been on chain: ask for a new NFT

Use a reward ID that names the export, so a retry asks for the same NFT:

```sh
curl -sS "$STUDIO/v1/rewards" -H "Authorization: Bearer $GAME_WRITE" -H 'Content-Type: application/json' \
  -d '{"collection":"<collection uuid>","player":"0x<linked wallet>","reward":"exp-<export id>","uri":"https://<your-game>/api/vault/item/<item key>.json"}'
# 201 {"item_id":2041,"contract":"0x46cf…0a8b","state":"draft",…}
```

Store `item_id` and `contract` on the export and mark it `requested`. The operator signs the issue from the Studio dashboard. The export is done when `GET /v1/rewards/exp-<export id>` answers `"state":"issued"`.

The `uri` should be public ERC-1155 metadata served by your own game, so you can recognise the token when it comes back.

### 1b. Item that came from the vault: ask for a release

If the player is exporting an item you credited from a vault deposit, ask for that same token back. Name the deposit you credited:

```sh
curl -sS "$STUDIO/v1/vault/release" -H "Authorization: Bearer $GAME_WRITE" -H 'Content-Type: application/json' \
  -d '{"collection":"0x46cf…0a8b","item_id":2041,"deposit_tx":"0x<deposit tx>","nonce":7,"player":"0x<depositor wallet>"}'
# 200 {…,"release_requested":1766200000000,"already":false,"release":{"to":"0x<vault>","data":"0xf297be66…","chainId":84532}}
```

* `player` is the **depositor** wallet recorded on your credit row, not necessarily the wallet the player links today. The token goes back there, so show it in your confirm dialog.
* Only send a release after the Studio has confirmed your credit (section 2). Otherwise the answer is 409 `Deposit not credited`.
* The export is done when `GET /v1/vault/released?wallet=<depositor>` lists that deposit (match `nonce` or `deposit_tx`), or `GET /v1/vault/status?…` answers `"state":"released"`. Do not decide it from who holds the token now: the player may sell it straight away.

### 1c. Errors

| Answer | Meaning | What to do |
| --- | --- | --- |
| 5xx, timeout, 429 | Temporary | Keep the export `pending`, retry later with the same body |
| 401, 403 | Key problem | Keep `pending`, fix the key |
| 400, 404, 409 | Refused for good (for example `Newer deposit exists`, `Player is not the depositor`) | Mark the export `failed` with the reason, stop retrying, show it to your ops. Do not refund the item automatically. If a failed release later shows up as released (the answer was lost), settle it to `onchain` |

## 2. Deposit: market -> game

The player sends the NFT into the vault from their own wallet with a normal ERC-1155 transfer: `safeTransferFrom(holder, vault, id, 1, "")`. One token per transfer. Your game can offer a button that opens the wallet with this call; it needs no signature from you.

### 2a. Find new deposits

When the player opens their inventory (cache for 15 to 30 seconds):

```sh
curl -sS "$STUDIO/v1/vault/deposits?wallet=0x<linked wallet>" -H "Authorization: Bearer $GAME_READ"
# 200 {"vault":"0x…","wallet":"0x…","synced_block":…,"deposits":[{"collection":"0x46cf…","item_id":2041,"owner":"0x…","nonce":7,"deposit_tx":"0x…","reward":"exp-<export id>","uri":"https://…/api/vault/item/sword.json",…}]}
```

Deposits appear about a minute after they reach the watcher's confirmations (10 blocks by default).

### 2b. Credit once, then confirm

For each entry:

1. Check `owner` equals this player's linked wallet. Never credit another player's deposit, even if it is listed.
2. Map the token to one of your items. Use your own export row (`reward` is `exp-<id>` and the export's collection and token match the deposit), or a `uri` on your own origin. Do not trust URIs on other hosts.
3. In **one transaction**: insert the `vault_credits` row (unique key) and add the item. A repeat or a concurrent request fails on the key and adds nothing.
4. Confirm to the Studio, naming the wallet:

```sh
curl -sS "$STUDIO/v1/vault/credit" -H "Authorization: Bearer $GAME_WRITE" -H 'Content-Type: application/json' \
  -d '{"collection":"0x46cf…0a8b","item_id":2041,"deposit_tx":"0x<deposit tx>","wallet":"0x<linked wallet>"}'
# 200 {…,"credited":1766200000000,"already":false}
```

A failed call is safe to repeat (`already:true` the second time). Retry temporary errors.

**If the Studio refuses the credit for good (400, 404, 409, for example `Return requested`), take the item back.** The Studio did not record your credit, so the token may be returned to the wallet (a studio can press "Return to depositor" on an uncredited deposit). In one transaction, remove the item if the player still has it and no export took it, mark the credit `revoked`, and flag it for your ops. This keeps the item from existing in the game and in the wallet at once.

### 2c. Deposits you cannot use

If a deposited token is not one your game supports (for example a collectible), do not credit it. Ask for it to be returned once:

```sh
curl -sS "$STUDIO/v1/vault/return" -H "Authorization: Bearer $GAME_WRITE" -H 'Content-Type: application/json' \
  -d '{"collection":"0x13433757350025266509a16fce36e751eed925be","item_id":1000,"deposit_tx":"0x<deposit tx>"}'
# 200 {…,"return_requested":1766200000000,"already":false,"release":{…}}
```

Tell the player the item is going back to their wallet. After a return request the deposit can never be credited.

## 3. Rules that keep the item in one place

* **Bind vault items to the depositor.** The vault returns a token only to the wallet that deposited it. If your game lets players trade or gift items, do not allow it for an item that came from the vault until it has been exported again. Otherwise the release would go to the original depositor.
* **Remove before you release.** Always take the item out of the inventory in the same transaction that records the export.
* **Credit at most once per deposit.** Unique key on `(collection, item_id, deposit_tx)`.
* **Watch for unexpected releases.** `GET /v1/vault/released` marks `"unexpected":true` when a token left the vault without a release or return request (signed outside the queue, or the depositor used the vault's emergency exit). If you had credited that deposit, flag the item for review or take it back. The Studio dashboard and a `vault_unexpected_release` warn event show these too.
* **Emergency exit.** If the KRADAN admin ever opens the vault's one-way emergency exit, new deposits stop and every depositor can withdraw their own token. Treat every credited vault item as no longer backed and follow the announcement from the KRADAN team.

## 4. Test it on Base Sepolia

1. With the vault not configured: every vault route answers 503 and your vault buttons are hidden.
2. Export an item that was never on chain: it leaves the inventory at once; after the operator signs, `GET /v1/rewards/exp-<id>` says `issued` and the NFT is in the wallet.
3. Sell it on the KRADAN Market to a second test wallet (test USDC).
4. From the second wallet, send it into the vault. Within about a minute the second player's inventory shows it, once. Reload several times: still once.
5. Export it again from the second player: the operator signs the release; the token returns to the second wallet with the same token ID; the export settles from `/v1/vault/released`.
6. Deposit a token your game does not support: it is not credited, and the return request appears in the dashboard.
7. Simulate a refused credit (for example a return requested in the dashboard before your credit call): the item is taken back and flagged.

Record the transaction hashes and timings as in [CHECKLIST.md](CHECKLIST.md).

## Reference

| Item | Value |
| --- | --- |
| Chain | Base Sepolia, 84532 |
| Market V2 | `0x46cf1afe72b4d42cb044ea0dadb13753d6bf0a8b` (new items, IDs from 2000) |
| Market V1 | `0x13433757350025266509a16fce36e751eed925be` (older items) |
| Vault | Given by the KRADAN operator after deployment (also in `GET /v1/vault/deposits` as `vault`) |
| Deposit | `safeTransferFrom(holder, vault, id, 1, "")` on the market contract |
| `Deposited(address,uint256,address,uint256)` topic | `0xc490a74c1058132dffb93944d555ddd1817ae53b7367ea1126ff123b1b134a58` |
| `Released(address,uint256,address,uint256)` topic | `0x913b1c84974fa10a36d09cf65699ce084527f3bb6f5aecc301f26a2aeecd9a8b` |
| `release(address,uint256,uint256)` selector | `0xf297be66` (signed by the operator, never by your game) |
| Contract security notes | [SECURITY_REVIEW.md](../../SECURITY_REVIEW.md) (KradanVault section). Internal review, not an audit |
