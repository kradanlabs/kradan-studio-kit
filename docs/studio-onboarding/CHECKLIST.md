# Phase 4 integration checklist and acceptance criteria

**Base Sepolia testnet only.** ROADMAP phase 4 exit: *an external studio maps one entitlement, handles transfer and reconnect, and reconciles retries without duplicates; integration time is measured.* This page turns that into checks a studio and the KRADAN operator can both verify.

Copy this file into your own notes, fill the boxes and the time log, and attach it to the [feedback](FEEDBACK_TEMPLATE.md).

## Setup

- [ ] Studio account created; token stored in a secret manager (not in a repository, chat or ticket)
- [ ] Game and one collection created; collection ID recorded
- [ ] Scoped write key on the reward service and read key on the inventory service (or one full key with a reason)
- [ ] Keys load from the secret manager; no key in client builds (check the shipped bundle with a text search for the first 8 characters)
- [ ] Studio base URL is HTTPS from the game server
- [ ] Test wallets on Base Sepolia only; none holds real funds

## Acceptance criteria

Each criterion needs evidence: a log line, a database row, a Studio response or a BaseScan link. All on Base Sepolia.

| # | Criterion | How to verify | Pass |
| --- | --- | --- | --- |
| A1 | **One entitlement mapped.** One in-game unlock is driven only by holding one KRADAN item | Document the mapping (reward kind, collection, what it unlocks). With the item held the unlock works; without it, it does not | [ ] |
| A2 | **Wallet binding is verified server-side.** | A forged signature, a reused nonce, an expired challenge and a challenge from another site are all rejected; one wallet per account and per wallet | [ ] |
| A3 | **Reward is recorded once.** | Award the same thing 5 times, including once with the response lost (kill the connection after sending). The Studio shows exactly one reward and one item ID | [ ] |
| A4 | **Retries without duplicates.** | Inject a timeout, a 502 and a 429. Every retry uses the same reward ID and body; 429 waits for `Retry-After`; 409 and 4xx are not retried | [ ] |
| A5 | **Crash recovery.** | Stop the server after the local claim row is written and before the Studio call. After restart the same reward ID completes; still one reward | [ ] |
| A6 | **Issuance followed.** | After the operator issues, the claim moves from pending to issued and the entitlement appears without manual steps | [ ] |
| A7 | **Transfer handled.** | Sell or transfer the item to a second test player's wallet. Within one sync interval the seller loses and the buyer gains the entitlement | [ ] |
| A8 | **Reconnect handled.** | A player unlinks and links another wallet: cached holdings of the old wallet are not reused; the entitlement follows the item, not the account | [ ] |
| A9 | **Failed reads never grant.** | With the Studio or RPC unavailable (502), nothing new is granted and the UI shows stale state; normal state returns after recovery | [ ] |
| A10 | **Key rotation and revocation.** | Rotate or revoke a key: the old key gets 401 at once; the service recovers with the new key without data loss | [ ] |
| A11 | **Reconciliation.** | Reward count in your claims table equals the Studio reward list for the game; every issued item has an issue receipt in the Studio (Monitoring and receipts card) and no mismatch flag | [ ] |

The pilot **stops** (MASTER_PLAN.md) if the studio cannot verify ownership or if any failed request creates a duplicate.

## Measuring integration time

Integration time is measured from the first action in step 1 of the quickstart to criterion A7 passing, in **active working hours**, with waits recorded separately.

| Field | Record |
| --- | --- |
| Start | Date and time of the first Studio request or dashboard visit |
| Active hours | Time people spent working on the integration (sum of sessions) |
| Elapsed time | Calendar time from start to A7 |
| Waiting on KRADAN | Time waiting for the issuance queue, answers or fixes (excluded from active hours) |
| Milestones | Time to first 201 from `POST /v1/rewards`; to first wallet link; to first issued item seen in game; to A7; to all criteria |
| Engine and stack | Engine, server language, hosting |
| People | Number of developers and their blockchain experience (none / some / experienced) |
| Support requests | Count, and the question each time |
| Failed signatures | Wallet prompts rejected or failed, and why |
| Duplicate grants | Must be 0 |
| Cost per sale | Gas paid on Base Sepolia for issue, list, approve, buy (from receipts) |

Targets from MASTER_PLAN.md, for comparison only: 5 minutes for a project, 15 minutes for the first test item, one hour for inventory, one day for a test market. Report actual results even when they miss.

### Time log

| Date | Start | End | Who (alias) | Step | Blocked on | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |

## Sign-off

- [ ] Studio lead confirms A1 to A11 with evidence
- [ ] KRADAN operator confirms the Studio shows one reward per award, issue receipts and no mismatch flags
- [ ] Feedback form sent
- [ ] Results recorded in STATUS.md by the KRADAN team (aliases only, no personal data, no keys)
