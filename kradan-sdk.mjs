// KRADAN Studio SDK for game servers and studio tooling. Base Sepolia testnet only: test items, no real money.
//
// One dependency-free module for the hosted KRADAN Studio HTTP API (docs/studio-onboarding/QUICKSTART.md):
//
//   createStudioAdmin({ baseUrl, studioToken })   studio account: dashboard, games, collections, keys, rotation
//   createStudioClient({ baseUrl, gameKey })      game server: rewards, ownership sync, item vault
//   registerStudio / recoverStudio                public account routes (no credential)
//   getItem / getCatalog                          public reads (no credential)
//   withRetry, KradanError, CHAIN_ID, REWARD_ID   shared retry and error rules
//
// Never bundle a studio token or a game key into a game client, browser or mobile app: both belong in a secret
// manager, used only by a server. This module signs nothing, holds no wallet key and sends no transaction.
// Wallet binding by signed challenge, claim bookkeeping and entitlement derivation live in the game-server
// reference: docs/studio-onboarding/sample-server/kradan.mjs (imports this module).
//
// The legacy local grant API (api.rs, PILOT.md) is not this API; its client lives in local-grant-sdk.mjs.

export const CHAIN_ID = 84532 // Base Sepolia. The Studio and the shared market refuse every other chain.
export const REWARD_ID = /^[\w.-]{1,80}$/ // Studio rule for reward IDs

export class KradanError extends Error {
  constructor (message, status = 400, { retryable = false, retryAfterMs = 0 } = {}) {
    super(message)
    this.status = status
    this.retryable = retryable
    this.retryAfterMs = retryAfterMs
  }
}

const KEY = /^[a-f0-9]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const TX = /^0x[0-9a-fA-F]{64}$/
const blank = v => v === undefined || v === null || v === ''
const isAddress = v => typeof v === 'string' && ADDRESS.test(v)
const isRef = v => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) || (typeof v === 'string' && /^(0|[1-9]\d{0,15})$/.test(v))
const unreachable = () => new KradanError('KRADAN Studio is unreachable; try again shortly', 502, { retryable: true })

function baseUrlOf (baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '')
  if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
    throw new KradanError('KRADAN Studio URL must use HTTPS (plain HTTP only on loopback)', 503)
  }
  return base
}

function credential (value, name) {
  const v = String(value || '').trim()
  if (!KEY.test(v)) throw new KradanError(name + ' must be the 64-character key from the Studio', 503)
  return v
}

// JSON request with no redirects and a timeout. Transport failures and non-JSON pages mean the request may or
// may not have reached the Studio: callers treat them as retryable (POST bodies are idempotent by reward ID).
async function send (fetchImpl, url, init, timeoutMs) {
  let r
  try {
    r = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', ...init.headers } })
  } catch {
    throw unreachable()
  }
  const data = await r.json().catch(() => null)
  if (!data || typeof data !== 'object') throw unreachable()
  return { r, data }
}

function rateLimit (r, data, fallback) {
  const after = Number(r.headers.get('retry-after'))
  throw new KradanError(data.error || fallback, 429, { retryable: true, retryAfterMs: Number.isFinite(after) && after > 0 ? after * 1000 : 1000 })
}

const vaultOff = (r, data) => r.status === 503 && data.error === 'Vault not configured'
const VAULT_OFF_MESSAGE = 'Item vault is not configured on this Studio'

/**
 * Game-server client for the Studio API. Pass the Studio base URL and the game key from your secret manager.
 * `fetch` can be a Cloudflare service binding's fetch (Worker-to-Worker calls over workers.dev are refused
 * by Cloudflare with error 1042, so Frontier calls the Studio through a binding).
 */
export function createStudioClient ({ baseUrl, gameKey, fetch: fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  const base = baseUrlOf(baseUrl)
  const key = credential(gameKey, 'Game key')

  async function request (path, body, allowMissing = false) {
    const { r, data } = await send(fetchImpl, base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + key },
      body: body && JSON.stringify(body)
    }, timeoutMs)
    if (r.ok) return { status: r.status, data }
    if (r.status === 404 && !body) return allowMissing ? { status: 404, data: null } : missing('Not found for this game key (unknown collection, item or deposit)')
    if (r.status === 429) rateLimit(r, data, 'Rate limit exceeded')
    if (vaultOff(r, data)) throw new KradanError(VAULT_OFF_MESSAGE, 503)
    if (r.status === 409) throw new KradanError(data.error || 'Conflict', 409)
    if (r.status === 502 || r.status === 503) throw new KradanError('Base Sepolia or the Studio is unavailable; try again shortly', r.status, { retryable: true })
    if (r.status === 401) throw new KradanError('Studio refused the game key (revoked or rotated?)', 401)
    if (r.status === 403) throw new KradanError('Game key scope does not allow this request', 403)
    if (r.status === 404) throw new KradanError('Studio does not know this collection for the game key', 404)
    throw new KradanError('Studio refused the request (' + r.status + ')', r.status)
  }
  const missing = message => { throw new KradanError(message, 404) }

  return {
    /** POST /v1/rewards. 201 first time, 200 for an identical retry, 409 if the same ID had another payload. */
    async recordReward ({ collection, player, reward, uri }) {
      if (!REWARD_ID.test(reward)) throw new KradanError('Reward ID must match ' + REWARD_ID)
      if (!isAddress(player)) throw new KradanError('Player wallet must be an address')
      const body = { collection, player: player.toLowerCase(), reward }
      if (uri !== undefined) body.uri = uri
      return request('/v1/rewards', body)
    },
    /** GET /v1/rewards/{reward}: state draft | pending | issued, plus owner, priceUnits and revision once issued. */
    async getReward (reward) {
      if (!REWARD_ID.test(reward)) throw new KradanError('Invalid reward ID')
      return (await request('/v1/rewards/' + encodeURIComponent(reward), undefined, true)).data
    },
    /** GET /v1/owners/{wallet}: this game's issued items that the wallet holds right now. */
    async owners (wallet) {
      if (!isAddress(wallet)) throw new KradanError('Invalid wallet')
      return (await request('/v1/owners/' + wallet.toLowerCase())).data || { wallet: wallet.toLowerCase(), items: [] }
    },

    // Item vault (docs/studio-onboarding/VAULT.md). An item is in one place at a time: in the game or on chain.
    /** GET /v1/vault/deposits?wallet=0x..: current deposits by the wallet, neither credited nor being returned. */
    async deposits (wallet) {
      if (!isAddress(wallet)) throw new KradanError('Invalid wallet')
      return (await request('/v1/vault/deposits?wallet=' + wallet.toLowerCase())).data
    },
    /** GET /v1/vault/released[?wallet=0x..]: deposits that left the vault, newest first. */
    async released (wallet) {
      if (!blank(wallet) && !isAddress(wallet)) throw new KradanError('Invalid wallet')
      const q = blank(wallet) ? '' : '?wallet=' + wallet.toLowerCase()
      return (await request('/v1/vault/released' + q)).data
    },
    /** GET /v1/vault/status: one deposit of this game's item, as recorded. */
    async vaultStatus (args) {
      const ref = depositRef(args)
      const q = new URLSearchParams({ collection: ref.collection, item_id: String(ref.item_id), deposit_tx: ref.deposit_tx })
      if (ref.nonce !== undefined) q.set('nonce', String(ref.nonce))
      return (await request('/v1/vault/status?' + q)).data
    },
    /** POST /v1/vault/credit: the game credited the item for the depositor's linked wallet (once per deposit). */
    async credit ({ wallet, ...args }) {
      if (!isAddress(wallet)) throw new KradanError('Invalid wallet')
      return (await request('/v1/vault/credit', { ...depositRef(args), wallet: wallet.toLowerCase() })).data
    },
    /** POST /v1/vault/release: ask the operator to release a credited deposit back to the depositor's wallet. */
    async release ({ player, ...args }) {
      if (!isAddress(player)) throw new KradanError('Player wallet must be an address')
      return (await request('/v1/vault/release', { ...depositRef(args), player: player.toLowerCase() })).data
    },
    /** POST /v1/vault/return: the game cannot use this deposit and never credited it. */
    async returnDeposit (args) {
      return (await request('/v1/vault/return', depositRef(args))).data
    }
  }
}

function pickDeposit (args) {
  const { collection, item_id: itemId, deposit_tx: depositTx } = args || {}
  if (!isAddress(collection)) throw new KradanError('Invalid collection address')
  if (!isRef(itemId)) throw new KradanError('Item ID must be a non-negative integer or decimal string')
  if (typeof depositTx !== 'string' || !TX.test(depositTx)) throw new KradanError('Invalid deposit_tx')
  return { collection: collection.toLowerCase(), item_id: itemId, deposit_tx: depositTx.toLowerCase() }
}

function depositRef (args) {
  const ref = pickDeposit(args)
  return { ...ref, ...(args.nonce !== undefined ? { nonce: args.nonce } : {}) }
}

/**
 * Studio-account client for the Studio dashboard API. The studio token controls every game in the studio:
 * keep it in a secret manager and off game servers (game servers use createStudioClient with a game key).
 */
export function createStudioAdmin ({ baseUrl, studioToken, fetch: fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  const base = baseUrlOf(baseUrl)
  const token = credential(studioToken, 'Studio token')

  async function request (path, body) {
    const { r, data } = await send(fetchImpl, base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token },
      body: body && JSON.stringify(body)
    }, timeoutMs)
    if (r.ok) return { status: r.status, data }
    if (r.status === 429) rateLimit(r, data, 'Rate limit exceeded')
    if (r.status === 401) throw new KradanError('Studio refused the studio token (rotated or recovered?)', 401)
    if (vaultOff(r, data)) throw new KradanError(VAULT_OFF_MESSAGE, 503)
    if (r.status === 502 || r.status === 503) throw new KradanError('Base Sepolia or the Studio is unavailable; try again shortly', r.status, { retryable: true })
    if (r.status === 404) throw new KradanError(data.error || 'Not found', 404)
    if (r.status === 409) throw new KradanError(data.error || 'Conflict', 409)
    throw new KradanError(data.error || 'Studio refused the request (' + r.status + ')', r.status)
  }

  return {
    /** GET /dashboard: studio name, markets, games, collections, rewards with issue calldata, receipts and vault. */
    async dashboard () { return (await request('/dashboard')).data },
    /** POST /games {name} -> {id}. Names are 1-48 letters, digits, spaces, `.`, `_` or `-`. */
    async createGame ({ name }) { return (await request('/games', { name })).data },
    /** POST /collections {game, name} -> {id}. One collection per kind of item. */
    async createCollection ({ game, name }) { return (await request('/collections', { game, name })).data },
    /** POST /keys: scoped key (`read` or `write`); `api` is shown once. Up to 10 active keys per game. */
    async createKey ({ game, scope, label, rpm, daily }) {
      const body = { game, scope }
      for (const [k, v] of Object.entries({ label, rpm, daily })) if (v !== undefined) body[k] = v
      return (await request('/keys', body)).data
    },
    /** GET /keys: active and revoked keys of the studio, without secrets. */
    async listKeys () { return (await request('/keys')).data },
    /** POST /keys/revoke {game, id}: stops one scoped key immediately. */
    async revokeKey ({ game, id }) { return (await request('/keys/revoke', { game, id })).data },
    /** POST /rotate {game}: replaces the game's full key immediately -> {api}. */
    async rotateGameKey ({ game }) { return (await request('/rotate', { game })).data },
    /** POST /revoke {game}: removes the game's full key. */
    async revokeGameKey ({ game }) { return (await request('/revoke', { game })).data },
    /** POST /contract {game, contract}: point a game at its own verified Base Sepolia deployment. */
    async setContract ({ game, contract }) { return (await request('/contract', { game, contract })).data },
    /** POST /v1/studio/rotate: new studio token and recovery code; the old ones stop at once. */
    async rotateToken () { return (await request('/v1/studio/rotate', {})).data },
    /** POST /v1/studio/recovery: fresh recovery code without changing the studio token. */
    async newRecoveryCode () { return (await request('/v1/studio/recovery', {})).data },
    /** POST /vault/return: studio asks to return an uncredited deposit of one of its games. */
    async returnVaultDeposit (args) { return (await request('/vault/return', depositRef(args))).data }
  }
}

async function publicRequest (baseUrl, path, body, fetchImpl, timeoutMs) {
  const base = baseUrlOf(baseUrl)
  const { r, data } = await send(fetchImpl, base + path, body ? { method: 'POST', body: JSON.stringify(body) } : { method: 'GET' }, timeoutMs)
  if (r.ok) return data
  if (r.status === 429) rateLimit(r, data, 'Too many attempts from this address; try again later')
  if (r.status === 404) return null
  if (r.status === 502 || r.status === 503) throw new KradanError('Base Sepolia or the Studio is unavailable; try again shortly', r.status, { retryable: true })
  throw new KradanError(data.error || 'Studio refused the request (' + r.status + ')', r.status)
}

/** POST /register {name} -> {token, recovery}. Both are shown once: store them in a secret manager. */
export function registerStudio ({ baseUrl, name, fetch: fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  return publicRequest(baseUrl, '/register', { name }, fetchImpl, timeoutMs)
}

/** POST /recover {recovery} -> new {token, recovery}; the old token and code stop at once. */
export function recoverStudio ({ baseUrl, recovery, fetch: fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  return publicRequest(baseUrl, '/recover', { recovery }, fetchImpl, timeoutMs)
}

/** GET /v1/items/{id}[?market=v1|v2|address]: public state of an issued item; null when unknown. */
export function getItem ({ baseUrl, id, market, fetch: fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  const okId = (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) || (typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id))
  if (!okId) return Promise.reject(new KradanError('Item ID must be a positive integer or decimal string'))
  const q = blank(market) ? '' : '?market=' + encodeURIComponent(String(market))
  return publicRequest(baseUrl, '/v1/items/' + String(id) + q, null, fetchImpl, timeoutMs)
}

/** GET /v1/catalog: the public player-market list with live chain state. */
export function getCatalog ({ baseUrl, fetch: fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  return publicRequest(baseUrl, '/v1/catalog', null, fetchImpl, timeoutMs)
}

/**
 * Retries only failures that are safe to retry with the exact same request: timeouts, 502/503 and 429
 * (honouring Retry-After). Never retries 400, 401, 403, 404 or 409, and never changes the reward ID.
 */
export async function withRetry (fn, { attempts = 4, baseMs = 500, maxMs = 30000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (!(e instanceof KradanError) || !e.retryable || i >= attempts) throw e
      const backoff = Math.min(maxMs, e.retryAfterMs || baseMs * 2 ** (i - 1))
      await sleep(backoff + Math.floor(Math.random() * 100))
    }
  }
}
