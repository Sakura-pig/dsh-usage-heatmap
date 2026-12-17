import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { apply } from '../index.js'

const homes = []
const makeHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'uhm-test-'))
  homes.push(home)
  return home
}
test.after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true })
})

const sessionDir = (home, name) => join(home, 'sessions', 'proj', name)
const writeJsonl = (home, name, lines) => {
  const dir = sessionDir(home, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
}
const writeFrames = (home, name, frames, { tornTail = 0, corruptMiddle = false } = {}) => {
  const dir = sessionDir(home, name)
  mkdirSync(dir, { recursive: true })
  const chunks = frames.map((line) => zstdCompressSync(Buffer.from(JSON.stringify(line) + '\n')))
  if (corruptMiddle && chunks.length >= 3) {
    chunks[1] = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(32, 0x20)])
  }
  let buffer = Buffer.concat(chunks)
  if (tornTail > 0) buffer = buffer.subarray(0, buffer.length - tornTail)
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), buffer)
}

const run = async (home, config) => {
  process.env.DSH_HOME = home
  const routes = []
  const disposers = []
  const ctx = {
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    webServer: {
      register: (route) => {
        routes.push(route)
        return () => {}
      },
    },
  }
  apply(ctx, config)
  const response = await routes[0].resource(new Request('http://127.0.0.1/api/usage-heatmap'))
  const payload = await response.json()
  for (const dispose of disposers) dispose()
  return payload
}

const record = (opts) => ({
  type: 'assistant/message',
  seq: opts.seq ?? 1,
  ...(opts.time === undefined ? {} : { time: opts.time }),
  data: {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      content: [],
      source: { provider: opts.provider ?? 'deepseek-official', model: opts.model ?? 'deepseek-flash' },
    },
    usage: opts.usage,
  },
})
const usage = (over = {}) => ({
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  ...over,
})
const dayOf = (payload, date) => payload.days.find((day) => day.date === date)
const close = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${actual}`)

// Beijing time helper: month is 0-based, hour/minute are Beijing wall-clock.
const bj = (year, month, day, hour, minute = 0) => Date.UTC(year, month, day, hour - 8, minute)

test('keeps identical calls from different providers', async () => {
  const home = makeHome()
  const time = bj(2026, 10, 2, 10, 0) // Monday, peak
  writeJsonl(home, 's1', [
    record({ seq: 1, time, provider: 'deepseek-official', usage: usage({ inputTokens: 1000000, totalTokens: 1000000 }) }),
    record({ seq: 2, time, provider: 'deepseek-account', usage: usage({ inputTokens: 1000000, totalTokens: 1000000 }) }),
  ])
  const payload = await run(home)
  const day = dayOf(payload, '2026-11-02')
  assert.equal(day.requests, 2, 'two providers at the same millisecond must both count')
  assert.equal(day.tokens, 2000000)
})

test('prefers the most specific configured price', async () => {
  const home = makeHome()
  const time = bj(2026, 10, 2, 10, 0)
  writeJsonl(home, 's1', [record({ time, model: 'gpt-6.2-astra', provider: 'p', usage: usage({ inputTokens: 1000000 }) })])
  const payload = await run(home, {
    prices: {
      'gpt-*': { currency: 'USD', hit: 0, miss: 1, out: 0 },
      'gpt-6.2-astra': { currency: 'USD', hit: 0, miss: 10, out: 0 },
    },
  })
  const model = dayOf(payload, '2026-11-02').models[0]
  close(model.cost.amount, 10, 'exact pattern wins over a wildcard')
})

test('honours DeepSeek peak boundaries', async () => {
  const home = makeHome()
  const entries = [11, 12, 13, 14, 17, 18].map((hour, index) => {
    const time = bj(2026, 10, 2, hour, 59)
    return record({ seq: index + 1, time, usage: usage({ inputTokens: 1000000 }) })
  })
  writeJsonl(home, 's1', entries)
  const payload = await run(home)
  // 11:59 and 14:59 / 17:59 are peak (2), 12:59 / 13:59 / 18:59 are off-peak (1)
  close(dayOf(payload, '2026-11-02').costs.CNY, 9, 'peak boundary total')
})

test('treats weekends and public holidays as off-peak', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 10, 7, 10, 0), usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 9, 1, 10, 0), usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home)
  close(dayOf(payload, '2026-11-07').costs.CNY, 1, 'Saturday morning is off-peak')
  close(dayOf(payload, '2026-10-01').costs.CNY, 1, 'National Day is off-peak')
})

test('uses the flat price before 2026-09-29', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [record({ time: bj(2026, 8, 23, 11, 0), usage: usage({ inputTokens: 1000000 }) })])
  const payload = await run(home)
  close(dayOf(payload, '2026-09-23').costs.CNY, 1.5, 'flat cache-miss price')
})

test('keeps archived days after logs disappear', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000000 }) })])
  const first = await run(home)
  assert.equal(dayOf(first, '2026-11-02').tokens, 1000000)
  rmSync(join(home, 'sessions'), { recursive: true, force: true })
  const second = await run(home)
  assert.equal(dayOf(second, '2026-11-02').tokens, 1000000, 'history survives log removal')
  close(dayOf(second, '2026-11-02').costs.CNY, 2, 'archived pricing recomputed')
})

test('keeps the larger archived token total when a log is unreadable', async () => {
  const home = makeHome()
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  mkdirSync(storage, { recursive: true })
  writeFileSync(
    join(storage, 'history.json'),
    JSON.stringify({
      version: 2,
      days: {
        '2026-11-02': {
          m: {
            'deepseek-official\u0000deepseek-flash': {
              m: 'deepseek-flash',
              p: 'deepseek-official',
              o: [0, 2000000, 0, 0, 1],
              k: [0, 0, 0, 0, 0],
            },
          },
        },
      },
    }),
  )
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000000 }) })])
  const payload = await run(home)
  assert.equal(dayOf(payload, '2026-11-02').tokens, 2000000, 'archive is not shrunk by a smaller scan')
})

test('recovers from a corrupted history file', async () => {
  const home = makeHome()
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  mkdirSync(storage, { recursive: true })
  writeFileSync(join(storage, 'history.json'), '{"version":2,"days":{"2026-11-02":')
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000000 }) })])
  const payload = await run(home)
  assert.equal(dayOf(payload, '2026-11-02').tokens, 1000000)
})

test('reads a v1 history file', async () => {
  const home = makeHome()
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  mkdirSync(storage, { recursive: true })
  writeFileSync(
    join(storage, 'history.json'),
    JSON.stringify({
      version: 1,
      days: { '2026-11-02': { m: { 'deepseek-flash': { p: 'deepseek-official', o: [0, 1000000, 0, 0, 1], k: [0, 0, 0, 0, 0] } } } },
    }),
  )
  const payload = await run(home)
  assert.equal(dayOf(payload, '2026-11-02').tokens, 1000000)
})

test('writes history atomically and leaves no temporary file', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000000 }) })])
  await run(home)
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  const names = readdirSync(storage)
  assert.deepEqual(names.filter((name) => name.endsWith('.tmp')), [])
  JSON.parse(readFileSync(join(storage, 'history.json'), 'utf8'))
})

test('skips a torn tail frame and keeps complete frames', async () => {
  const home = makeHome()
  const lines = [0, 1, 2].map((index) =>
    record({ seq: index + 1, time: bj(2026, 10, 2, 10 + index, 0), usage: usage({ inputTokens: 1000 }) }),
  )
  writeFrames(home, 's1', lines, { tornTail: 12 })
  const payload = await run(home)
  assert.equal(payload.source.records, 2, 'complete frames still counted')
})

test('skips a corrupt middle frame and keeps the rest', async () => {
  const home = makeHome()
  const lines = [0, 1, 2].map((index) =>
    record({ seq: index + 1, time: bj(2026, 10, 2, 10 + index, 0), usage: usage({ inputTokens: 1000 }) }),
  )
  writeFrames(home, 's1', lines, { corruptMiddle: true })
  const payload = await run(home)
  assert.equal(payload.source.records, 2)
})

test('reports records without a timestamp instead of guessing the day', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, usage: usage({ inputTokens: 1000 }) }),
    record({ seq: 2, time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000 }) }),
  ])
  const payload = await run(home)
  assert.equal(payload.source.ignored.noTime, 1)
  assert.equal(payload.source.records, 1)
})

test('reports usage records without a token breakdown', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 10, 2, 10, 0), usage: usage({ totalTokens: 5000 }) }),
    record({ seq: 2, time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000 }) }),
  ])
  const payload = await run(home)
  assert.equal(payload.source.ignored.zeroTokens, 1)
  assert.equal(dayOf(payload, '2026-11-02').tokens, 1000)
})

test('applies relay, self-hosted and subscription provider overrides', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 10, 2, 10, 0), provider: 'relay', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 10, 2, 10, 0), provider: 'local', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 3, time: bj(2026, 10, 2, 10, 0), provider: 'sub', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home, {
    providers: {
      relay: { kind: 'relay', currency: 'USD', scale: 2, peak: false },
      local: { kind: 'self-hosted' },
      sub: { kind: 'subscription', quotaTokensPerMonth: 10000000 },
    },
  })
  const byProvider = Object.fromEntries(dayOf(payload, '2026-11-02').models.map((model) => [model.provider, model]))
  close(byProvider.relay.cost.amount, 2, 'relay: 1M miss x 2 USD')
  assert.equal(byProvider.relay.cost.currency, 'USD')
  assert.equal(byProvider.local.cost, null)
  assert.equal(byProvider.local.kind, 'self-hosted')
  assert.equal(byProvider.sub.cost, null)
  assert.equal(payload.plans.sub.quotaTokensPerMonth, 10000000)
  assert.equal(dayOf(payload, '2026-11-02').tokenOnlyTokens, 2000000)
})

test('leaves unknown models token-only', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), model: 'acme-7b', provider: 'x', usage: usage({ inputTokens: 1000 }) })])
  const payload = await run(home)
  const model = dayOf(payload, '2026-11-02').models[0]
  assert.equal(model.cost, null)
  assert.equal(model.quality, 'none')
  assert.equal(model.kind, 'unpriced')
  assert.equal(dayOf(payload, '2026-11-02').costs.CNY, undefined)
})

test('lets a user price override the built-in table and scopes by provider', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 10, 2, 10, 0), provider: 'other', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home, {
    prices: { 'deepseek-flash': { currency: 'USD', hit: 0, miss: 2, out: 0, provider: 'deepseek-official' } },
  })
  const models = dayOf(payload, '2026-11-02').models
  const official = models.find((model) => model.provider === 'deepseek-official')
  const other = models.find((model) => model.provider === 'other')
  close(official.cost.amount, 2, 'scoped user price applies')
  assert.equal(other.cost.currency, 'CNY', 'other provider keeps the built-in price')
})

test('deduplicates fork and seed copies across session files', async () => {
  const home = makeHome()
  const line = record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000 }) })
  writeJsonl(home, 'parent', [line])
  writeJsonl(home, 'fork', [line])
  const payload = await run(home)
  assert.equal(payload.source.records, 1)
  assert.equal(payload.source.duplicates, 1)
})

test('rebuilds from logs when the ledger is corrupted', async () => {
  const home = makeHome()
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  mkdirSync(storage, { recursive: true })
  writeFileSync(join(storage, 'ledger.json'), 'not json')
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000 }) })])
  const payload = await run(home)
  assert.equal(dayOf(payload, '2026-11-02').tokens, 1000)
})

test('yields to the event loop during a large scan', async () => {
  const home = makeHome()
  for (let index = 0; index < 300; index += 1) {
    writeJsonl(home, `s${index}`, [
      record({ seq: 1, time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 100 }) }),
      record({ seq: 2, time: bj(2026, 10, 2, 10, 1), usage: usage({ inputTokens: 100 }) }),
    ])
  }
  let ticks = 0
  const timer = setInterval(() => {
    ticks += 1
  }, 1)
  await run(home)
  clearInterval(timer)
  assert.ok(ticks >= 1, `scan blocked the event loop (ticks=${ticks})`)
})

// ---------------------------------------------------------------- Alibaba routes

test('prices an Alibaba route by its own peak window', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 11, 16, 10, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 11, 16, 7, 59), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 3, time: bj(2026, 11, 16, 23, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 4, time: bj(2026, 11, 16, 21, 59), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home)
  const day = dayOf(payload, '2026-12-16')
  // 10:00 and 21:59 are peak (2/M); 07:59 and 23:00 are off-peak (1/M).
  close(day.costs.CNY, 6, 'Bailian 22:00-08:00 off-peak window')
  const model = day.models[0]
  assert.equal(model.cost.currency, 'CNY')
  assert.equal(model.quality, 'official')
  assert.equal(model.vendor, 'Alibaba')
})

test('does not exempt weekends or holidays on Alibaba routes', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 11, 19, 14, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 11, 19, 14, 0), provider: 'deepseek-official', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 3, time: bj(2026, 9, 1, 10, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 4, time: bj(2026, 9, 1, 10, 0), provider: 'deepseek-official', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home)
  const saturday = dayOf(payload, '2026-12-19')
  assert.equal(saturday.models.find((entry) => entry.provider === 'qianwen').cost.amount, 2, 'Bailian peak on Saturday')
  assert.equal(saturday.models.find((entry) => entry.provider === 'deepseek-official').cost.amount, 1, 'DeepSeek valley on Saturday')
  const holiday = dayOf(payload, '2026-10-01')
  assert.equal(holiday.models.find((entry) => entry.provider === 'qianwen').cost.amount, 2, 'Bailian peak on a public holiday')
  assert.equal(holiday.models.find((entry) => entry.provider === 'deepseek-official').cost.amount, 1, 'DeepSeek valley on a public holiday')
})

test('matches dated snapshots of deepseek-v4.1-flash', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 11, 16, 23, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash-1017', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 11, 16, 23, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash-1214', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home)
  const day = dayOf(payload, '2026-12-16')
  assert.equal(day.models.length, 2)
  for (const model of day.models) {
    assert.equal(model.quality, 'official')
    assert.equal(model.cost.amount, 1)
  }
})

test('labels a global price row reused on an Alibaba route as an estimate', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 11, 19, 14, 0), provider: 'qianwen', model: 'deepseek-v4-pro', usage: usage({ inputTokens: 1000000 }) }),
    record({ seq: 2, time: bj(2026, 11, 19, 14, 0), provider: 'qianwen', model: 'qwen4-max', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home)
  const day = dayOf(payload, '2026-12-19')
  const pro = day.models.find((entry) => entry.model === 'deepseek-v4-pro')
  assert.equal(pro.quality, 'reference', 'Bailian has not published a deepseek-v4-pro rate we verify')
  assert.equal(pro.vendor, 'Alibaba')
  close(pro.cost.amount, 9, 'the route peak rule applies to the reused DeepSeek pro row')
  const qwen = day.models.find((entry) => entry.model === 'qwen4-max')
  assert.equal(qwen.quality, 'reference')
  close(qwen.cost.amount, 10, 'a flat reference row is not split by peak')
})

test('migrates a version 2 history file to version 3', async () => {
  const home = makeHome()
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  mkdirSync(storage, { recursive: true })
  writeFileSync(
    join(storage, 'history.json'),
    JSON.stringify({
      version: 2,
      days: {
        '2026-11-02': {
          m: {
            'deepseek-official\u0000deepseek-flash': {
              m: 'deepseek-flash',
              p: 'deepseek-official',
              o: [0, 1000000, 0, 0, 1],
              k: [0, 0, 0, 0, 0],
            },
          },
        },
      },
    }),
  )
  writeJsonl(home, 's1', [record({ time: bj(2026, 10, 2, 10, 0), usage: usage({ inputTokens: 1000 }) })])
  const payload = await run(home)
  assert.equal(dayOf(payload, '2026-11-02').tokens, 1000000, 'version 2 archive is still read')
  assert.equal(JSON.parse(readFileSync(join(storage, 'history.json'), 'utf8')).version, 3)
})

test('announces the coupon interface with the integration off by default', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ seq: 1, time: bj(2026, 11, 16, 10, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000 }) }),
    record({ seq: 2, time: bj(2026, 11, 16, 10, 0), provider: 'deepseek-official', usage: usage({ inputTokens: 1000 }) }),
  ])
  const payload = await run(home)
  const integration = payload.integrations.aliyunCoupon
  assert.equal(integration.enabled, false, 'the interface ships switched off')
  assert.match(integration.route, /^\/api\/[a-z0-9-]+\/overview$/, 'default route is a same-origin path')
  assert.deepEqual(integration.providers, ['qianwen'], 'only voucher-capable routes are announced')
})

test('lets config enable the coupon interface and override its options', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ time: bj(2026, 11, 16, 10, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000 }) }),
  ])
  const payload = await run(home, {
    coupon: { enabled: true, route: '/api/other/overview', providers: ['qianwen', 'my-relay'] },
  })
  assert.equal(payload.integrations.aliyunCoupon.enabled, true)
  assert.equal(payload.integrations.aliyunCoupon.route, '/api/other/overview')
  assert.deepEqual(payload.integrations.aliyunCoupon.providers, ['qianwen', 'my-relay'])
  const fallback = await run(home, { coupon: { enabled: true, route: 'https://example.com/overview' } })
  assert.match(fallback.integrations.aliyunCoupon.route, /^\/api\/[a-z0-9-]+\/overview$/)
})

test('keeps the coupon route on the same origin and normalises its options', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ time: bj(2026, 11, 16, 10, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000 }) }),
  ])
  for (const route of ['//evil.example/steal', '/\\evil.example/steal', 'http://evil.example/x']) {
    const payload = await run(home, { coupon: { enabled: true, route } })
    assert.match(
      payload.integrations.aliyunCoupon.route,
      /^\/api\/[a-z0-9-]+\/overview$/,
      `${JSON.stringify(route)} is not same-origin`,
    )
  }
  const cleaned = await run(home, { coupon: { enabled: true, providers: [' qianwen ', 'qianwen', '', 7] } })
  assert.deepEqual(cleaned.integrations.aliyunCoupon.providers, ['qianwen'])
})

test('applies provider overrides on top of an Alibaba route price', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ time: bj(2026, 11, 19, 14, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000000 }) }),
  ])
  const payload = await run(home, { providers: { qianwen: { scale: 1.5, currency: 'USD' } } })
  const model = dayOf(payload, '2026-12-19').models[0]
  assert.equal(model.cost.currency, 'USD', 'provider currency override wins')
  close(model.cost.amount, 3, 'Bailian peak rate 2 multiplied by the configured scale 1.5')
})

test('keeps a version 2 archive split on an Alibaba route as a legacy estimate', async () => {
  const home = makeHome()
  const storage = join(home, 'storages', 'dsh-usage-heatmap')
  mkdirSync(storage, { recursive: true })
  writeFileSync(
    join(storage, 'history.json'),
    JSON.stringify({
      version: 2,
      days: {
        '2026-12-19': {
          m: {
            'qianwen\u0000deepseek-v4.1-flash': {
              m: 'deepseek-v4.1-flash',
              p: 'qianwen',
              o: [0, 1000000, 0, 0, 1],
              k: [0, 1000000, 0, 0, 1],
            },
          },
        },
      },
    }),
  )
  const payload = await run(home)
  const model = dayOf(payload, '2026-12-19').models[0]
  assert.equal(model.quality, 'reference', 'a pre-profile split is not presented as an official route-rule price')
  close(model.cost.amount, 3, 'archived buckets are still priced as stored')
  const saved = JSON.parse(readFileSync(join(storage, 'history.json'), 'utf8'))
  assert.equal(saved.days['2026-12-19'].m['qianwen\u0000deepseek-v4.1-flash'].r, 'legacy', 'legacy provenance survives the migration')
})

test('reports one uniform entry per provider profile', async () => {
  const home = makeHome()
  writeJsonl(home, 's1', [
    record({ time: bj(2026, 11, 16, 10, 0), provider: 'qianwen', model: 'deepseek-v4.1-flash', usage: usage({ inputTokens: 1000 }) }),
  ])
  const payload = await run(home)
  const ids = payload.pricing.providers.map((entry) => entry.id)
  assert.deepEqual(ids, ['deepseek', 'alibaba'])
  for (const entry of payload.pricing.providers) {
    assert.equal(typeof entry.id, 'string')
    assert.equal(typeof entry.match, 'string')
    assert.equal(typeof entry.label, 'string')
    assert.equal(typeof entry.currency, 'string')
    assert.equal(typeof entry.source, 'string')
    assert.equal(typeof entry.updated, 'string')
    assert.ok(entry.peak && typeof entry.peak.kind === 'string')
    assert.ok(Array.isArray(entry.prices))
  }
  const deepseek = payload.pricing.providers.find((entry) => entry.id === 'deepseek')
  assert.deepEqual(deepseek.peak.windows, [[9, 12], [14, 18]])
  const alibaba = payload.pricing.providers.find((entry) => entry.id === 'alibaba')
  assert.deepEqual(alibaba.peak, { kind: 'off-peak-window', window: { start: 22, end: 8 } })
  assert.equal(alibaba.prices.length, 1)
  assert.equal(alibaba.currency, 'CNY')
})

// ---------------------------------------------------------------- browser helpers

const loadClientPlugin = async () => {
  let captured = null
  globalThis.window = { __ModuleLoader__: { load(definition) { captured = definition } } }
  const noop = () => undefined
  const fakeReact = {
    createElement: () => null,
    useCallback: (fn) => fn,
    useEffect: noop,
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, noop],
  }
  await import(new URL('../client.js', import.meta.url).href + '?test=' + Date.now())
  return captured.factory((name) => (name === 'react' ? fakeReact : {}))
}

const zhStrings = {
  couponBalance: '余额',
  couponFace: '面值',
  couponUsed: '已用',
  couponExpiry: '到期',
  couponSheets: '共 {n} 张券',
  couponEstimate: '估算',
  updated: '更新于',
}

// The browser half keeps the interface and the snapshot reader; no estimate.
test('browser helpers expose the coupon interface without rendering by default', async () => {
  const client = await loadClientPlugin()
  const { couponSummary, couponVisible, couponTitle, money2 } = client.helpers

  assert.equal(couponSummary({ coupon: null }), null, 'an unconfigured plugin yields no summary')
  assert.equal(couponSummary({}), null)
  assert.equal(couponSummary(null), null)
  assert.equal(couponSummary({ coupon: { currency: 'CNY', remaining: 'n/a' } }), null, 'a malformed balance is not shown as zero')
  assert.equal(couponSummary({ coupon: { currency: 'CNY', remaining: null } }), null, 'a null balance is not shown as zero')
  assert.equal(couponSummary({ coupon: { currency: 'CNY', remaining: '' } }), null, 'an empty balance is not shown as zero')
  const withoutUsed = couponSummary({ coupon: { currency: 'CNY', remaining: 10, nominal: 0, used: null } })
  assert.equal(withoutUsed.used, null, 'a null used amount stays unknown instead of becoming zero')
  assert.equal(withoutUsed.nominal, null)

  const summary = couponSummary({
    at: Date.UTC(2026, 11, 16, 1, 0, 0),
    error: null,
    coupon: {
      currency: 'CNY',
      remaining: 297.6019904714,
      nominal: 300,
      used: 2.3980095286,
      count: 1,
      expiry: '2027-12-07T01:00:00.000Z',
    },
  })
  assert.equal(summary.currency, 'CNY')
  close(summary.remaining, 297.6019904714, 'remaining balance')
  assert.equal(summary.expiry, Date.parse('2027-12-07T01:00:00.000Z'), 'expiry is the coupon date, not an estimate')
  assert.equal(summary.count, 1)
  assert.equal(money2('CNY', summary.remaining), '¥297.60')
  assert.equal(money2('USD', 0.5), '$0.50')

  const title = couponTitle(summary, zhStrings, 'zh')
  assert.match(title, /余额 ¥297\.60/)
  assert.match(title, /面值 ¥300\.00/)
  assert.match(title, /到期 2027\/12\/07/)
  assert.match(title, /估算/)
  assert.doesNotMatch(title, /刷新失败/, 'the tooltip carries no refresh error')
  assert.doesNotMatch(title, /约可用/, 'the tooltip promises no remaining days')

  // Interface only: the row renders when the host turns the integration on.
  assert.equal(couponVisible({ enabled: true }, summary), true)
  assert.equal(couponVisible({ enabled: false }, summary), false, 'off by default')
  assert.equal(couponVisible(undefined, summary), false, 'a host without the payload renders nothing')
  assert.equal(couponVisible({ enabled: true }, null), false, 'no snapshot renders nothing')
})
