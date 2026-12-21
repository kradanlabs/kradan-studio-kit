// Tests for the reference game-server integration against a fake Studio. No network, no wallet, no chain.
//   node docs/studio-onboarding/sample-server/kradan-test.mjs
import assert from 'node:assert/strict'
import {
  createStudioClient, withRetry, walletChallenge, walletLink, walletUnlink, claimReward, syncInventory,
  entitlements, rewardIdFor, MemoryStore, challengeMessage
} from './kradan.mjs'

const KEY = 'a'.repeat(64)
const ORIGIN = 'https://game.example'
const A = '0x' + '1'.repeat(40)
const B = '0x' + '2'.repeat(40)
const COLLECTION = '11111111-2222-3333-4444-555555555555'
const noSleep = { sleep: async () => {} }

// Fake Studio with the documented semantics: 201 first write, 200 identical retry, 409 changed payload,
// optional injected failures, and a chain view of who holds which item.
function fakeStudio () {
  const rewards = new Map()
  const holders = new Map() // item_id -> owner
  let next = 1000
  const s = { rewards, holders, calls: [], failNext: [], lostResponses: 0 }
  s.issue = (reward, owner) => { const r = rewards.get(reward); holders.set(r.item_id, owner ?? r.player) }
  s.fetch = async (url, init) => {
    const u = new URL(url)
    s.calls.push(init.method + ' ' + u.pathname)
    assert.equal(init.headers.authorization, 'Bearer ' + KEY)
    const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
    const fail = s.failNext.shift()
    if (fail === 'timeout') throw new DOMException('timed out', 'TimeoutError')
    if (fail === 'html') return new Response('<html>bad gateway</html>', { status: 502 })
    if (fail === 429) return reply({ error: 'Rate limit exceeded' }, 429, { 'retry-after': '2' })
    if (fail === 502) return reply({ error: 'Network unavailable' }, 502)
    if (init.method === 'POST' && u.pathname === '/v1/rewards') {
      const b = JSON.parse(init.body)
      if (b.collection !== COLLECTION) return reply({ error: 'Not found' }, 404)
      const prior = rewards.get(b.reward)
      if (prior) {
        if (prior.player !== b.player || prior.collection !== b.collection) return reply({ error: 'Reward ID already used' }, 409)
        return reply({ ...prior, state: 'draft' }, 200)
      }
      const row = { reward: b.reward, player: b.player, collection: b.collection, item_id: next++, contract: '0xmarket' }
      rewards.set(b.reward, row)
      if (s.lostResponses > 0) { s.lostResponses--; throw new DOMException('timed out', 'TimeoutError') } // recorded, reply lost
      return reply({ ...row, state: 'draft' }, 201)
    }
    let m = u.pathname.match(/^\/v1\/rewards\/(.+)$/)
    if (m) {
      const r = rewards.get(decodeURIComponent(m[1]))
      if (!r) return reply({ error: 'Not found' }, 404)
      const owner = holders.get(r.item_id)
      return reply({ ...r, state: owner ? 'issued' : 'pending', owner: owner ?? null, priceUnits: '0', revision: owner ? '1' : '0', block: '1' })
    }
    m = u.pathname.match(/^\/v1\/owners\/(0x[0-9a-f]{40})$/)
    if (m) {
      const items = [...rewards.values()].filter(r => holders.get(r.item_id) === m[1])
        .map(r => ({ reward: r.reward, collection: r.collection, item_id: r.item_id, contract: r.contract, priceUnits: '0', revision: '1', block: '1' }))
      return reply({ wallet: m[1], items })
    }
    return reply({ error: 'Not found' }, 404)
  }
  return s
}

// Stand-in signature: "signed:<address>:<nonce>". Recovery returns the address only when the nonce matches.
const sign = (address, message) => 'signed:' + address + ':' + message.match(/Nonce: (\w+)/)[1]
const verify = (message, signature) => {
  const [, address, nonce] = signature.split(':')
  return message.includes('Nonce: ' + nonce) ? address : '0x' + '0'.repeat(40)
}

const tests = []
const test = (name, fn) => tests.push([name, fn])

test('client refuses plain HTTP outside loopback and malformed keys', () => {
  assert.throws(() => createStudioClient({ baseUrl: 'http://studio.example', gameKey: KEY }), /HTTPS/)
  assert.throws(() => createStudioClient({ baseUrl: 'https://studio.example', gameKey: 'short' }), /64-character/)
  createStudioClient({ baseUrl: 'http://127.0.0.1:4181', gameKey: KEY })
})

test('wallet binding: valid signature links once; replay, wrong wallet, wrong site and expiry fail', async () => {
  const store = new MemoryStore()
  const now = 1_700_000_000_000
  const { nonce, message } = await walletChallenge(store, 'p1', A, ORIGIN, now, { game: 'Example Quest' })
  assert.match(message, /^game\.example wants you to sign in/)
  assert.match(message, /Chain ID: 84532/)
  assert.equal(await walletLink(store, 'p1', nonce, sign(A, message), ORIGIN, now + 1000, { verify }), A)
  await assert.rejects(walletLink(store, 'p1', nonce, sign(A, message), ORIGIN, now + 2000, { verify }), e => e.status === 409)

  const c2 = await walletChallenge(store, 'p2', B, ORIGIN, now)
  await assert.rejects(walletLink(store, 'p2', c2.nonce, sign(A, c2.message), ORIGIN, now, { verify }), e => e.status === 401)
  await assert.rejects(walletLink(store, 'p2', c2.nonce, sign(B, c2.message), 'https://evil.example', now, { verify }), /another site/)
  await assert.rejects(walletLink(store, 'p2', c2.nonce, sign(B, c2.message), ORIGIN, now + 11 * 60 * 1000, { verify }), e => e.status === 410)
  await assert.rejects(walletLink(store, 'p3', c2.nonce, sign(B, c2.message), ORIGIN, now, { verify }), e => e.status === 409)

  const c3 = await walletChallenge(store, 'p3', A, ORIGIN, now)
  await assert.rejects(walletLink(store, 'p3', c3.nonce, sign(A, c3.message), ORIGIN, now, { verify }), /another character/)
})

test('rewards: a lost response and repeated retries record exactly one item', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  const store = new MemoryStore()
  store.wallets.set('p1', A)
  studio.lostResponses = 1 // the Studio records the reward but the reply times out
  studio.failNext.push(502, 429)
  const first = await claimReward(store, client, { game: 'quest', kind: 'founder', player: 'p1', collection: COLLECTION, now: 1, retry: noSleep })
  assert.equal(first.state, 'pending')
  assert.equal(first.itemId, 1000)
  for (let i = 0; i < 5; i++) await claimReward(store, client, { game: 'quest', kind: 'founder', player: 'p1', collection: COLLECTION, now: 2, retry: noSleep })
  assert.equal(studio.rewards.size, 1)
  assert.equal(studio.calls.filter(c => c === 'POST /v1/rewards').length, 4) // lost reply, 502, 429, then 200
})

test('rewards: a crash between the local row and the Studio call resumes with the same ID', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  const store = new MemoryStore()
  store.wallets.set('p1', A)
  studio.failNext.push('timeout', 'timeout', 'timeout', 'timeout')
  await assert.rejects(claimReward(store, client, { game: 'quest', kind: 'founder', player: 'p1', collection: COLLECTION, now: 1, retry: noSleep }), e => e.retryable)
  assert.equal((await store.getClaim('quest-founder-p1')).state, 'requested')
  const done = await claimReward(store, client, { game: 'quest', kind: 'founder', player: 'p1', collection: COLLECTION, now: 2, retry: noSleep })
  assert.equal(done.reward, 'quest-founder-p1')
  assert.equal(studio.rewards.size, 1)
})

test('rewards: 409 and 404 are not retried', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  await client.recordReward({ collection: COLLECTION, player: A, reward: 'quest-founder-p9' })
  await assert.rejects(withRetry(() => client.recordReward({ collection: COLLECTION, player: B, reward: 'quest-founder-p9' }), noSleep), e => e.status === 409)
  await assert.rejects(withRetry(() => client.recordReward({ collection: 'other', player: A, reward: 'quest-founder-p8' }), noSleep), e => e.status === 404)
  assert.equal(studio.calls.length, 3)
})

test('non-JSON answers count as unreachable and are retried', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  studio.failNext.push('html')
  const r = await withRetry(() => client.recordReward({ collection: COLLECTION, player: A, reward: 'quest-founder-p7' }), noSleep)
  assert.equal(r.status, 201)
})

test('429 honours Retry-After', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  studio.failNext.push(429)
  const waits = []
  await withRetry(() => client.owners(A), { sleep: async ms => waits.push(ms) })
  assert.ok(waits[0] >= 2000 && waits[0] < 2100)
})

test('ownership sync: issue, transfer to another player, and reconnect with a new wallet', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  const store = new MemoryStore()
  store.wallets.set('seller', A)
  store.wallets.set('buyer', B)
  const claim = await claimReward(store, client, { game: 'quest', kind: 'founder', player: 'seller', collection: COLLECTION, now: 0, retry: noSleep })
  let s = await syncInventory(store, client, 'seller', 60_000)
  assert.equal(s.items.length, 0) // recorded, not issued yet
  assert.equal(s.claims[0].state, 'pending')

  studio.issue(claim.reward) // operator signs issue() from the Studio queue
  s = await syncInventory(store, client, 'seller', 120_000)
  assert.equal(s.claims[0].state, 'issued')
  assert.deepEqual([...entitlements('quest', s.items)], ['founder'])

  studio.holders.set(1000, B) // sold on the market
  assert.equal((await syncInventory(store, client, 'seller', 130_000)).items.length, 1) // cached for 30 s
  assert.equal((await syncInventory(store, client, 'seller', 130_000, { force: true })).items.length, 0)
  assert.deepEqual([...entitlements('quest', (await syncInventory(store, client, 'buyer', 130_000)).items)], ['founder'])

  // Reconnect: the buyer unlinks and links a new wallet. The cache is keyed by wallet and is not reused.
  await walletUnlink(store, 'buyer')
  assert.equal((await syncInventory(store, client, 'buyer', 131_000)).wallet, null)
  const C = '0x' + '3'.repeat(40)
  store.wallets.set('buyer', C)
  assert.equal((await syncInventory(store, client, 'buyer', 131_000)).items.length, 0)
  studio.holders.set(1000, C) // player moved the item to the new wallet themselves
  assert.equal((await syncInventory(store, client, 'buyer', 140_000, { force: true })).items.length, 1) // force still caches for 5 s
})

test('ownership sync: a failed read keeps the cache, marks it stale and never grants new items', async () => {
  const studio = fakeStudio()
  const client = createStudioClient({ baseUrl: 'https://studio.example', gameKey: KEY, fetch: studio.fetch })
  const store = new MemoryStore()
  store.wallets.set('p1', A)
  assert.equal((await syncInventory(store, client, 'p1', 0)).items.length, 0)
  studio.rewards.set('quest-founder-p1', { reward: 'quest-founder-p1', player: A, collection: COLLECTION, item_id: 1000, contract: '0xmarket' })
  studio.issue('quest-founder-p1')
  studio.failNext.push(502)
  const s = await syncInventory(store, client, 'p1', 60_000)
  assert.equal(s.stale, true)
  assert.equal(s.items.length, 0)
})

test('reward IDs are stable and validated', () => {
  assert.equal(rewardIdFor('quest', 'founder', 'p1'), 'quest-founder-p1')
  assert.throws(() => rewardIdFor('quest', 'bad-kind', 'p1'), /no hyphen/)
  assert.throws(() => rewardIdFor('quest', 'founder', 'x'.repeat(80)), /shorten/)
  assert.doesNotThrow(() => challengeMessage({ domain: 'a', uri: 'https://a', address: A, nonce: 'n', issuedAt: 0, expiresAt: 1 }))
})

test('optional: a real personal_sign signature verifies with ethers (skipped without ethers)', async () => {
  let ethers
  try { ethers = await import('ethers') } catch { return 'skipped' }
  // Throwaway key generated in memory for this test only. It never leaves the process.
  const wallet = ethers.Wallet.createRandom()
  const store = new MemoryStore()
  const { nonce, message } = await walletChallenge(store, 'p1', wallet.address, ORIGIN, 0)
  const signature = await wallet.signMessage(message)
  assert.equal(await walletLink(store, 'p1', nonce, signature, ORIGIN, 1), wallet.address.toLowerCase())
})

let failed = 0
for (const [name, fn] of tests) {
  try {
    const r = await fn()
    console.log((r === 'skipped' ? 'skip ' : 'ok   ') + name)
  } catch (e) {
    failed++
    console.error('FAIL ' + name + '\n' + (e?.stack || e))
  }
}
if (failed) { console.error(failed + ' failed'); process.exit(1) }
console.log('All ' + tests.length + ' sample-server tests passed')
