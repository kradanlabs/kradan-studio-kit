// Reference game-server integration with KRADAN Studio. Base Sepolia testnet only: test items, no real money.
//
// This mirrors what KRADAN: Frontier does in its server/kradan.mjs and server/accounts.mjs:
//   1. bind a player to a wallet with a signed challenge (the game server verifies the signature),
//   2. record a reward in the Studio with a stable reward ID (idempotent, safe to retry),
//   3. let the KRADAN operator issue the item on-chain from the Studio issuance queue,
//   4. read ownership back from the Studio and derive in-game entitlements from what the wallet holds now.
//
// The Studio HTTP client, error rules and retry helper come from the SDK (../../../kradan-sdk.mjs, re-exported
// here); this module adds the game-server pattern on top. It holds no wallet key, signs nothing and sends no
// transaction. The game key lives only on the game server.
// Dependency-free except signature recovery, which defaults to ethers.verifyMessage (pass your own `verify`).
// Storage is an interface (MemoryStore below); schema.sql shows the same tables for SQLite or Cloudflare D1.

import { KradanError, withRetry, createStudioClient, CHAIN_ID, REWARD_ID } from '../../../kradan-sdk.mjs'

export { KradanError, withRetry, createStudioClient, CHAIN_ID, REWARD_ID }

export const CHALLENGE_TTL = 10 * 60 * 1000
export const HOLDINGS_TTL = 30 * 1000
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

// ------------------------------------------------------------------ wallet binding by signed challenge

/** EIP-4361 style text. Built from lines so editors and bundlers cannot change the signed text. */
export function challengeMessage ({ domain, uri, address, nonce, issuedAt, expiresAt, game = 'your game' }) {
  return [`${domain} wants you to sign in with your Ethereum account:`, address, '',
    `Link this wallet to your ${game} character. Signing is free and does not move funds or approve spending.`, '',
    `URI: ${uri}`, 'Version: 1', `Chain ID: ${CHAIN_ID}`, `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`, `Expiration Time: ${new Date(expiresAt).toISOString()}`].join('\n')
}

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/** Step 1: the signed-in player asks to link `address`. Returns the exact message the wallet must sign. */
export async function walletChallenge (store, player, address, origin, now, { game } = {}) {
  if (typeof address !== 'string' || !ADDRESS.test(address)) throw new KradanError('Invalid wallet address')
  const url = new URL(origin)
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)))
  const message = challengeMessage({ domain: url.host, uri: url.origin, address: address.toLowerCase(), nonce, issuedAt: now, expiresAt: now + CHALLENGE_TTL, game })
  await store.putChallenge({ nonce, player, address: address.toLowerCase(), message, expires: now + CHALLENGE_TTL })
  return { nonce, message }
}

async function defaultVerify (message, signature) {
  const { verifyMessage } = await import('ethers')
  return verifyMessage(message, signature).toLowerCase()
}

/**
 * Step 2: the client returns the nonce and the personal_sign signature. The server recovers the signer itself;
 * it never trusts an address the client claims. One wallet per character and one character per wallet.
 */
export async function walletLink (store, player, nonce, signature, origin, now, { verify = defaultVerify } = {}) {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) throw new KradanError('Invalid challenge')
  const ch = await store.getChallenge(nonce)
  if (!ch || ch.player !== player || ch.used) throw new KradanError('Challenge already used or unknown', 409)
  if (ch.expires <= now) throw new KradanError('Challenge expired; request a new one', 410)
  const url = new URL(origin)
  if (!ch.message.startsWith(url.host + ' wants you') || !ch.message.includes('\nURI: ' + url.origin + '\n')) throw new KradanError('Challenge was issued for another site')
  let signer = null
  try { signer = String(await verify(ch.message, signature)).toLowerCase() } catch { signer = null }
  if (!signer || signer !== ch.address) throw new KradanError('Signature does not match the wallet', 401)
  // Consume the challenge and insert the link atomically, so a replayed or racing request links nothing.
  return store.consumeChallengeAndLink(nonce, player, signer, now)
}

export async function walletUnlink (store, player) {
  await store.unlinkWallet(player)
}

// ------------------------------------------------------------------ rewards, issuance and ownership sync

/** One stable ID per award. Derive it from facts that never change (game, award kind, player account ID). */
export const rewardIdFor = (game, kind, player) => {
  if (!/^[\w.]{1,40}$/.test(kind)) throw new KradanError('Award kind must be letters, digits, _ or . (no hyphen)')
  const id = `${game}-${kind}-${player}`
  if (!REWARD_ID.test(id)) throw new KradanError('Reward ID must match ' + REWARD_ID + '; shorten the game, kind or player ID')
  return id
}

const publicClaim = c => c && { reward: c.reward, kind: c.kind, wallet: c.wallet, itemId: c.item_id ?? null, contract: c.contract ?? null, state: c.state }

/**
 * Record an award for the player's linked wallet. Local row first, so a retry after a timeout reuses the same
 * reward ID; the Studio is idempotent per ID, so the item can never be recorded twice.
 * The wallet is fixed when the claim is first recorded. Relinking another wallet later does not move it.
 */
export async function claimReward (store, studio, { game, kind, player, collection, uri, now, retry = {} }) {
  const wallet = await store.getWallet(player)
  if (!wallet) throw new KradanError('Link a wallet first')
  const reward = rewardIdFor(game, kind, player)
  const prior = await store.getClaim(reward)
  if (prior && prior.state !== 'requested') return publicClaim(prior)
  await store.insertClaimIfAbsent({ reward, kind, player, wallet, state: 'requested', created: now, checked: now, uri })
  const claim = await store.getClaim(reward)
  const { data } = await withRetry(() => studio.recordReward({ collection, player: claim.wallet, reward: claim.reward, uri: claim.uri }), retry)
  await store.updateClaim(reward, { item_id: data.item_id ?? null, contract: data.contract ?? null, state: 'pending', checked: now })
  return publicClaim(await store.getClaim(reward))
}

/**
 * Refresh claim states and the wallet's holdings. Call on login, on reconnect and when the player opens the
 * inventory. Holdings come from the chain via the Studio, so a market sale moves the entitlement to the buyer.
 * A failed read keeps the last cached holdings and reports `stale: true`; never grant on a failed read.
 */
export async function syncInventory (store, studio, player, now, { force = false } = {}) {
  const ttl = force ? 5000 : HOLDINGS_TTL
  for (const claim of await store.claimsFor(player)) {
    if (claim.state === 'issued' || claim.state === 'requested' || now - claim.checked <= ttl) continue
    try {
      const r = await studio.getReward(claim.reward)
      if (r) await store.updateClaim(claim.reward, { state: r.state, checked: now })
    } catch (e) { if (!(e instanceof KradanError) || !e.retryable) throw e }
  }
  const wallet = await store.getWallet(player)
  let items = []
  let stale = false
  if (wallet) {
    const cache = await store.getHoldings(player)
    // The cache is keyed by wallet: after an unlink and relink to another wallet it is never reused.
    if (cache && cache.wallet === wallet && now - cache.fetched < ttl) items = cache.items
    else {
      try {
        const r = await studio.owners(wallet)
        items = (r.items || []).map(i => ({ reward: i.reward, itemId: String(i.item_id), contract: i.contract, listed: i.priceUnits !== '0', revision: i.revision, block: i.block }))
        await store.putHoldings(player, { wallet, items, fetched: now })
      } catch (e) {
        if (!(e instanceof KradanError) || !e.retryable) throw e
        stale = true
        items = cache && cache.wallet === wallet ? cache.items : []
      }
    }
  } else await store.clearHoldings(player)
  return { chainId: CHAIN_ID, wallet: wallet ?? null, items, stale, claims: (await store.claimsFor(player)).map(publicClaim) }
}

/** Award kinds this player can use right now: only items the linked wallet holds. A listed item still counts. */
export function entitlements (game, items) {
  const prefix = game + '-'
  return new Set(items.filter(i => i.reward.startsWith(prefix)).map(i => i.reward.slice(prefix.length).split('-')[0]))
}

// ------------------------------------------------------------------ storage

/** In-memory store with the same atomicity rules as the SQL in schema.sql. For tests and prototypes only. */
export class MemoryStore {
  constructor () {
    this.challenges = new Map()
    this.wallets = new Map() // player -> address
    this.claims = new Map() // reward -> row
    this.holdings = new Map() // player -> {wallet, items, fetched}
  }

  async putChallenge (c) {
    const now = c.expires - CHALLENGE_TTL
    for (const [n, v] of this.challenges) if (v.expires < now) this.challenges.delete(n)
    this.challenges.set(c.nonce, { ...c, used: false })
  }

  async getChallenge (nonce) { return this.challenges.get(nonce) ?? null }

  async consumeChallengeAndLink (nonce, player, address) {
    const ch = this.challenges.get(nonce)
    if (!ch || ch.used || ch.player !== player) throw new KradanError('Challenge already used', 409)
    for (const [p, a] of this.wallets) if (a === address && p !== player) throw new KradanError('This wallet is linked to another character', 409)
    if (this.wallets.has(player) && this.wallets.get(player) !== address) throw new KradanError('This character already has a linked wallet; unlink it first', 409)
    ch.used = true
    this.wallets.set(player, address)
    return address
  }

  async getWallet (player) { return this.wallets.get(player) ?? null }
  async unlinkWallet (player) { this.wallets.delete(player) }
  async getClaim (reward) { const c = this.claims.get(reward); return c ? { ...c } : null }
  async insertClaimIfAbsent (row) { if (!this.claims.has(row.reward)) this.claims.set(row.reward, { ...row }) }
  async updateClaim (reward, patch) { Object.assign(this.claims.get(reward), patch) }
  async claimsFor (player) { return [...this.claims.values()].filter(c => c.player === player).map(c => ({ ...c })) }
  async getHoldings (player) { return this.holdings.get(player) ?? null }
  async putHoldings (player, h) { this.holdings.set(player, h) }
  async clearHoldings (player) { this.holdings.delete(player) }
}