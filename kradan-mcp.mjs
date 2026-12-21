#!/usr/bin/env node
// KRADAN Studio MCP server: stdio transport, JSON-RPC 2.0, one JSON message per line. No dependencies.
// Wraps the hosted KRADAN Studio HTTP API (Base Sepolia testnet only; test items, no real money) as MCP tools
// so a studio's AI agent can connect a game: register a studio, create games, collections and keys, record
// rewards, follow issuance and ownership, use the item vault, and read the public player-market catalog.
//
// Config (environment):
//   KRADAN_STUDIO_URL     Studio base URL (required): the https://<studio-host> given in onboarding
//   KRADAN_STUDIO_TOKEN   studio token: enables studio_* tools (studio account admin)
//   KRADAN_GAME_KEY       game key: enables game_* and vault_* tools (game server)
// Secrets stay on the host that runs this server and are never echoed back. Never put a studio token or a game
// key in a game client, browser or mobile app. `node kradan-mcp.mjs --help` prints configuration help.

import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  KradanError, registerStudio, recoverStudio, getCatalog, getItem, createStudioAdmin, createStudioClient
} from './kradan-sdk.mjs'

const VERSION = '1.0.1'
const HERE = dirname(fileURLToPath(import.meta.url))
const baseUrl = (process.env.KRADAN_STUDIO_URL || '').trim()
const studioToken = (process.env.KRADAN_STUDIO_TOKEN || '').trim()
const gameKey = (process.env.KRADAN_GAME_KEY || '').trim()

const HELP = `KRADAN Studio MCP server ${VERSION} (stdio, JSON-RPC 2.0). Base Sepolia testnet only.

Environment:
  KRADAN_STUDIO_URL    Studio base URL (required): the https://<studio-host> from your onboarding
  KRADAN_STUDIO_TOKEN  studio token; enables studio_* tools (studio account admin)
  KRADAN_GAME_KEY      game key; enables game_* and vault_* tools (game server)

Without a token or key only the public tools (register_studio, recover_studio, get_catalog, get_item) load.

MCP client configuration (Claude Desktop, Cursor, OpenCode and other stdio MCP clients):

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

Docs are also exposed as MCP resources (kradan://docs/quickstart, ...). Test: node kradan-mcp-test.mjs (in the repo).
`

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(HELP)
  process.exit(0)
}

if (!baseUrl) {
  console.error('KRADAN MCP: KRADAN_STUDIO_URL is required (the https://<studio-host> from your onboarding)')
  process.exit(1)
}

let admin = null
let game = null
try {
  if (studioToken) admin = createStudioAdmin({ baseUrl, studioToken })
  if (gameKey) game = createStudioClient({ baseUrl, gameKey })
} catch (e) {
  console.error('KRADAN MCP: ' + (e?.message || e))
  process.exit(1)
}

const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {}
const need = (v, label) => { if (typeof v !== 'string' || !v.trim()) throw new KradanError('Check input: ' + label + ' is required', 400) }
const ADDRESS = { type: 'string', description: '0x-prefixed 20-byte address' }
const REF = { type: ['integer', 'string'], description: 'Non-negative integer or decimal string' }

const tools = [
  // ---------------------------------------------------------------- public (no credential)
  {
    name: 'register_studio', need: 'public', readOnly: false,
    description: 'Create a KRADAN Studio account (POST /register). Returns {token, recovery}, shown once: store both in a secret manager; token is KRADAN_STUDIO_TOKEN. Rate-limited per client IP. Testnet only.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Studio name: 1-48 letters, digits, spaces, . _ or -' } }, required: ['name'] },
    run: ({ name }) => { need(name, 'name'); return registerStudio({ baseUrl, name }) }
  },
  {
    name: 'recover_studio', need: 'public', readOnly: false,
    description: 'Exchange a studio recovery code for a new studio token and recovery code (POST /recover). The old token and old code stop working at once.',
    inputSchema: { type: 'object', properties: { recovery: { type: 'string', description: '64-character hex recovery code shown at registration' } }, required: ['recovery'] },
    run: ({ recovery }) => { need(recovery, 'recovery'); return recoverStudio({ baseUrl, recovery }) }
  },
  {
    name: 'get_catalog', need: 'public', readOnly: true,
    description: 'Public player-market catalog (GET /v1/catalog): every issued item on the shared Base Sepolia markets with game, collection, live owner, priceUnits (USDC base units, 6 decimals), revision, listed flag and metadata; plus markets, payment token and fees (seller 95%, studio 3%, platform 2%).',
    inputSchema: { type: 'object', properties: {} },
    run: () => getCatalog({ baseUrl })
  },
  {
    name: 'get_item', need: 'public', readOnly: true,
    description: 'Public state of one issued item (GET /v1/items/{id}): contract, version, owner, priceUnits, revision, block. Optional market v1 | v2 | address; default checks both shared markets. Unknown ID answers null.',
    inputSchema: { type: 'object', properties: { id: { type: ['integer', 'string'], description: 'On-chain item ID (decimal)' }, market: { type: 'string', description: 'Optional: v1, v2 or a market contract address' } }, required: ['id'] },
    run: ({ id, market }) => getItem({ baseUrl, id, market })
  },

  // ---------------------------------------------------------------- studio account (KRADAN_STUDIO_TOKEN)
  {
    name: 'studio_dashboard', need: 'studio', readOnly: true,
    description: 'Studio dashboard (GET /dashboard): studio name, issuing market and shared markets, games (id, name, active key, contract), collections, rewards with item_id and the issue calldata the KRADAN operator signs, recent receipts, and item-vault requests/alerts.',
    inputSchema: { type: 'object', properties: {} },
    run: () => admin.dashboard()
  },
  {
    name: 'studio_create_game', need: 'studio', readOnly: false,
    description: 'Create a game in the studio (POST /games) -> {id}. Next: studio_create_collection, then a key (studio_create_key for a scoped key or studio_rotate_game_key for a full key).',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    run: ({ name }) => { need(name, 'name'); return admin.createGame({ name }) }
  },
  {
    name: 'studio_create_collection', need: 'studio', readOnly: false,
    description: 'Create a collection in a game (POST /collections {game, name}) -> {id}. One collection per kind of item. Rewards are recorded into a collection.',
    inputSchema: { type: 'object', properties: { game: { type: 'string', description: 'Game UUID from studio_create_game' }, name: { type: 'string' } }, required: ['game', 'name'] },
    run: ({ game: id, name }) => { need(id, 'game'); need(name, 'name'); return admin.createCollection({ game: id, name }) }
  },
  {
    name: 'studio_create_key', need: 'studio', readOnly: false,
    description: 'Create a scoped game key (POST /keys): scope read or write; optional label, rpm (1-6000 per minute) and daily (1-100000 new rewards per day). The response carries api, shown once: store it in the game server secret manager as KRADAN_GAME_KEY. Up to 10 active scoped keys per game.',
    inputSchema: { type: 'object', properties: { game: { type: 'string' }, scope: { type: 'string', enum: ['read', 'write'] }, label: { type: 'string' }, rpm: { type: 'integer' }, daily: { type: 'integer' } }, required: ['game', 'scope'] },
    run: ({ game: id, scope, label, rpm, daily }) => { need(id, 'game'); need(scope, 'scope'); return admin.createKey({ game: id, scope, label, rpm, daily }) }
  },
  {
    name: 'studio_list_keys', need: 'studio', readOnly: true,
    description: 'List the studio\'s game keys (GET /keys) with scope, label, limits and revocation time, without secrets; also the default limits and allowed scopes.',
    inputSchema: { type: 'object', properties: {} },
    run: () => admin.listKeys()
  },
  {
    name: 'studio_revoke_key', need: 'studio', readOnly: false,
    description: 'Revoke one scoped key immediately (POST /keys/revoke {game, id}). The key answers 401 from then on.',
    inputSchema: { type: 'object', properties: { game: { type: 'string' }, id: { type: 'string', description: 'Key id from studio_list_keys' } }, required: ['game', 'id'] },
    run: ({ game: id, id: keyId }) => { need(id, 'game'); need(keyId, 'id'); return admin.revokeKey({ game: id, id: keyId }) }
  },
  {
    name: 'studio_rotate_game_key', need: 'studio', readOnly: false,
    description: 'Replace a game\'s full key (POST /rotate {game}) -> {api}, shown once; store it as KRADAN_GAME_KEY. The old full key stops at once; scoped keys are not affected.',
    inputSchema: { type: 'object', properties: { game: { type: 'string' } }, required: ['game'] },
    run: ({ game: id }) => { need(id, 'game'); return admin.rotateGameKey({ game: id }) }
  },
  {
    name: 'studio_revoke_game_key', need: 'studio', readOnly: false,
    description: 'Remove a game\'s full key (POST /revoke {game}). Scoped keys keep working.',
    inputSchema: { type: 'object', properties: { game: { type: 'string' } }, required: ['game'] },
    run: ({ game: id }) => { need(id, 'game'); return admin.revokeGameKey({ game: id }) }
  },
  {
    name: 'studio_set_contract', need: 'studio', readOnly: false,
    description: 'Point a game at its own verified Base Sepolia market contract (POST /contract {game, contract}). Rewards already recorded keep the contract they were recorded with; new rewards use this contract.',
    inputSchema: { type: 'object', properties: { game: { type: 'string' }, contract: ADDRESS }, required: ['game', 'contract'] },
    run: ({ game: id, contract }) => { need(id, 'game'); need(contract, 'contract'); return admin.setContract({ game: id, contract }) }
  },
  {
    name: 'studio_rotate_token', need: 'studio', readOnly: false,
    description: 'Replace the studio token and recovery code (POST /v1/studio/rotate) -> {token, recovery}, shown once. Update KRADAN_STUDIO_TOKEN; games, keys and rewards are kept; the old token stops at once.',
    inputSchema: { type: 'object', properties: {} },
    run: () => admin.rotateToken()
  },
  {
    name: 'studio_new_recovery', need: 'studio', readOnly: false,
    description: 'Issue a fresh studio recovery code (POST /v1/studio/recovery) -> {recovery}, shown once. The studio token stays the same.',
    inputSchema: { type: 'object', properties: {} },
    run: () => admin.newRecoveryCode()
  },
  {
    name: 'studio_vault_return', need: 'studio', readOnly: false,
    description: 'Ask the KRADAN operator to return an uncredited item-vault deposit of one of the studio\'s games to its depositor (POST /vault/return {collection, item_id, deposit_tx, nonce?}). Only before a game credits it.',
    inputSchema: { type: 'object', properties: { collection: ADDRESS, item_id: REF, deposit_tx: { type: 'string' }, nonce: REF }, required: ['collection', 'item_id', 'deposit_tx'] },
    run: args => admin.returnVaultDeposit(args)
  },

  // ---------------------------------------------------------------- game server (KRADAN_GAME_KEY)
  {
    name: 'game_record_reward', need: 'game', readOnly: false,
    description: 'Record an in-game reward on the Studio (POST /v1/rewards): {collection, player = the player\'s linked wallet, reward = your stable unique ID matching [\\w.-]{1,80}, uri? = https:// or ipfs:// (max 300 chars, optional)}. 201 first time, 200 for an identical retry, 409 if the same reward ID was used with a different payload: never change the ID on retry. Returns item_id, contract, state draft and the issue calldata for the KRADAN operator: recording mints nothing on-chain. Retry timeouts, 429 and 5xx with the exact same body.',
    inputSchema: { type: 'object', properties: { collection: { type: 'string', description: 'Collection UUID' }, player: ADDRESS, reward: { type: 'string' }, uri: { type: 'string' } }, required: ['collection', 'player', 'reward'] },
    run: async ({ collection, player, reward, uri }) => { need(collection, 'collection'); need(reward, 'reward'); const r = await game.recordReward({ collection, player, reward, uri }); return { http_status: r.status, ...r.data } }
  },
  {
    name: 'game_get_reward', need: 'game', readOnly: true,
    description: 'Follow one reward (GET /v1/rewards/{reward}): state draft (no item ID yet) | pending (recorded, not issued on-chain yet) | issued; plus owner, priceUnits (USDC base units, 0 = not listed), revision and block. Poll no more than every 30 s. A 502 means ownership is unknown: keep the last known state and retry.',
    inputSchema: { type: 'object', properties: { reward: { type: 'string' } }, required: ['reward'] },
    run: ({ reward }) => { need(reward, 'reward'); return game.getReward(reward) }
  },
  {
    name: 'game_get_owners', need: 'game', readOnly: true,
    description: 'Ownership sync (GET /v1/owners/{wallet}): this game\'s issued items the wallet holds now (reward, collection, item_id, contract, priceUnits, revision, block). Call on login, reconnect and inventory open; cache about 30 s keyed by wallet. A failed read is unknown ownership: never grant new entitlements from it.',
    inputSchema: { type: 'object', properties: { wallet: ADDRESS }, required: ['wallet'] },
    run: ({ wallet }) => game.owners(wallet)
  },
  {
    name: 'vault_deposits', need: 'game', readOnly: true,
    description: 'Current item-vault deposits by one wallet for this game (GET /v1/vault/deposits?wallet=): not yet credited and not being returned, oldest first, with nonce, deposit_tx and reward reference.',
    inputSchema: { type: 'object', properties: { wallet: ADDRESS }, required: ['wallet'] },
    run: ({ wallet }) => game.deposits(wallet)
  },
  {
    name: 'vault_credit', need: 'game', readOnly: false,
    description: 'Credit a vault deposit in the game once (POST /v1/vault/credit {collection, item_id, deposit_tx, wallet, nonce?}). wallet must be the depositor (the player\'s linked wallet). Credit your own database first in one transaction, then call; a repeat answers already:true. 409 Return requested / Item is not in the vault / Wallet is not the depositor.',
    inputSchema: { type: 'object', properties: { collection: ADDRESS, item_id: REF, deposit_tx: { type: 'string' }, wallet: ADDRESS, nonce: REF }, required: ['collection', 'item_id', 'deposit_tx', 'wallet'] },
    run: args => game.credit(args)
  },
  {
    name: 'vault_release', need: 'game', readOnly: false,
    description: 'Remove a credited in-game item and ask the KRADAN operator to release its vault deposit back to the depositor (POST /v1/vault/release {collection, item_id, deposit_tx, player, nonce?}). Response carries the release calldata the operator signs. Done when vault_status/vault_released shows released, not when the wallet holds the token.',
    inputSchema: { type: 'object', properties: { collection: ADDRESS, item_id: REF, deposit_tx: { type: 'string' }, player: ADDRESS, nonce: REF }, required: ['collection', 'item_id', 'deposit_tx', 'player'] },
    run: args => game.release(args)
  },
  {
    name: 'vault_return', need: 'game', readOnly: false,
    description: 'For an item this game cannot use: ask the KRADAN operator to return an uncredited vault deposit to its depositor (POST /v1/vault/return {collection, item_id, deposit_tx, nonce?}). Only before a credit; after a return request the deposit can no longer be credited.',
    inputSchema: { type: 'object', properties: { collection: ADDRESS, item_id: REF, deposit_tx: { type: 'string' }, nonce: REF }, required: ['collection', 'item_id', 'deposit_tx'] },
    run: args => game.returnDeposit(args)
  },
  {
    name: 'vault_released', need: 'game', readOnly: true,
    description: 'Item-vault deposits of this game that left the vault (GET /v1/vault/released[?wallet=]), newest first, with release_tx, release_block, nonce, requested (release | return | null) and unexpected flag. unexpected=true means nobody requested the release: flag the credited item for review.',
    inputSchema: { type: 'object', properties: { wallet: ADDRESS } },
    run: ({ wallet }) => game.released(wallet)
  },
  {
    name: 'vault_status', need: 'game', readOnly: true,
    description: 'One vault deposit of this game\'s item as recorded (GET /v1/vault/status?collection=&item_id=&deposit_tx=&nonce=): state, owner, nonce, current (false once a later deposit of the token exists), credited, release_requested, return_requested, release_tx, unexpected_release.',
    inputSchema: { type: 'object', properties: { collection: ADDRESS, item_id: REF, deposit_tx: { type: 'string' }, nonce: REF }, required: ['collection', 'item_id', 'deposit_tx'] },
    run: args => game.vaultStatus(args)
  }
]

const DOCS = [
  { uri: 'kradan://docs/quickstart', name: 'Studio quickstart', file: 'QUICKSTART.md', description: 'Connecting a game to KRADAN Studio end to end: account, game, collection, keys, wallet binding, rewards, issuance, ownership sync, retries, engines, SDK and MCP' },
  { uri: 'kradan://docs/mcp', name: 'MCP server guide', file: 'MCP.md', description: 'This server: configuration, credentials, tool list, resources and safety notes' },
  { uri: 'kradan://docs/checklist', name: 'Integration checklist', file: 'CHECKLIST.md', description: 'Acceptance criteria A1-A11 and how integration time is measured' },
  { uri: 'kradan://docs/vault', name: 'Item vault guide', file: 'VAULT.md', description: 'Vault deposits, credits, releases and returns: example calls, rules and a test plan' },
  { uri: 'kradan://docs/feedback', name: 'Feedback template', file: 'FEEDBACK_TEMPLATE.md', description: 'What the studio sends back after the pilot' }
]

const available = () => tools.filter(t => t.need === 'public' || (t.need === 'studio' && admin) || (t.need === 'game' && game))

const instructions = [
  'KRADAN Studio on Base Sepolia testnet only: test items, no real money.',
  'Flow: register_studio -> studio_create_game -> studio_create_collection -> studio_create_key (scope write) -> game_record_reward -> the KRADAN operator signs issue() from the issuance queue -> game_get_reward and game_get_owners to follow and sync ownership. Item vault: vault_* tools.',
  admin ? 'studio_* tools are enabled with KRADAN_STUDIO_TOKEN.' : 'KRADAN_STUDIO_TOKEN is not set: studio_* tools are hidden.',
  game ? 'game_* and vault_* tools are enabled with KRADAN_GAME_KEY.' : 'KRADAN_GAME_KEY is not set: game_* and vault_* tools are hidden.',
  'Tokens, recovery codes and game keys are shown once: store them in a secret manager, never commit them or put them in a game client. Read kradan://docs/quickstart and kradan://docs/mcp before integrating.',
  'Errors: 429, 502 and 503 are safe to retry with the exact same payload (honour Retry-After); never retry 400, 401, 403, 404, 409 and never change a reward ID.'
].join(' ')

function send (message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

function errorText (e) {
  if (e instanceof KradanError) {
    let text = 'KRADAN Studio error (HTTP ' + e.status + '): ' + e.message
    if (e.retryable) text += ' — retry with the exact same payload' + (e.retryAfterMs ? ' after about ' + Math.ceil(e.retryAfterMs / 1000) + ' s' : '')
    return text
  }
  return 'Error: ' + (e?.message || String(e))
}

const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18']

async function readDoc (file) {
  for (const p of [join(HERE, 'docs', 'studio-onboarding', file), join(HERE, file)]) {
    try { return await readFile(p, 'utf8') } catch {}
  }
  return null
}

async function handle (msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
    return fail(null, -32600, 'Invalid Request')
  }
  const id = msg.id
  const notification = id === undefined
  const p = obj(msg.params)
  const method = msg.method

  if (notification) return // notifications (initialized, cancelled, ...) get no reply

  try {
    if (method === 'initialize') {
      const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : ''
      return reply(id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'kradan-studio', version: VERSION },
        instructions
      })
    }
    if (method === 'ping') return reply(id, {})
    if (method === 'tools/list') {
      return reply(id, {
        tools: available().map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.readOnly === true } }))
      })
    }
    if (method === 'tools/call') {
      const tool = available().find(t => t.name === p.name)
      if (!tool) return fail(id, -32602, 'Unknown tool: ' + String(p.name))
      try {
        const out = await tool.run(obj(p.arguments))
        return reply(id, { content: [{ type: 'text', text: out === null ? 'null' : typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] })
      } catch (e) {
        return reply(id, { isError: true, content: [{ type: 'text', text: errorText(e) }] })
      }
    }
    if (method === 'resources/list') {
      return reply(id, { resources: DOCS.map(({ uri, name, description }) => ({ uri, name, description, mimeType: 'text/markdown' })) })
    }
    if (method === 'resources/read') {
      const doc = DOCS.find(d => d.uri === p.uri)
      if (!doc) return fail(id, -32002, 'Resource not found: ' + String(p.uri))
      const text = await readDoc(doc.file)
      if (text === null) return fail(id, -32002, 'Resource not found: ' + String(p.uri))
      return reply(id, { contents: [{ uri: doc.uri, mimeType: 'text/markdown', text }] })
    }
    return fail(id, -32601, 'Method not found: ' + method)
  } catch (e) {
    return fail(id, -32603, 'Internal error: ' + (e?.message || String(e)))
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { fail(null, -32700, 'Parse error'); return }
  handle(msg).catch(e => fail(msg?.id, -32603, 'Internal error: ' + (e?.message || String(e))))
})
