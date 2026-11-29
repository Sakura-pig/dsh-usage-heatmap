/**
 * Usage heatmap (host half).
 *
 * Reads this machine's DSH session logs under `$DSH_HOME/sessions`, folds every
 * assistant usage record into per-day token and CNY aggregates, and serves them to
 * the browser client at `GET /api/usage-heatmap`.
 *
 * Counting rules:
 * - A record is identified by (time, model, usage). The same API call can appear in
 *   a legacy log and its v4 copy, and a forked Session replays its parent's history
 *   into a new log; deduplicating by that key counts each call once.
 * - Money is an estimate from the official DeepSeek CNY price list with the
 *   peak / off-peak split.
 * - Nothing leaves the machine: no network request is made from here.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { zstdDecompressSync } from 'node:zlib'

export const inject = ['webServer']

/** Session files written by DSH: `session.jsonl.zstd` and `session.v4.jsonl.zstd`. */
const SESSION_NAME = /^session(\.v\d+)?\.jsonl(\.zstd)?$/
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const CURRENCY = 'CNY'
const TIME_ZONE = 'Asia/Shanghai'
const MAX_DEPTH = 4
/** Cache the built payload while the scanned file fingerprints stay the same. */
const FINGERPRINT_TTL_MS = 15000
const LEDGER_VERSION = 3

const PRICING_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'
const TABLE_UPDATED = '2026-11-29'
/** [off-peak, peak] CNY per 1M tokens; peak prices are twice the off-peak ones. */
const PRICE_TABLE = {
  'deepseek-v4-flash-vision-exp': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  'deepseek-v4-flash': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  'deepseek-flash': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  'deepseek-v4-pro': { hit: [0.15, 0.3], miss: [4.5, 9], out: [13.5, 27] },
}
const PRICE_KEYS = Object.keys(PRICE_TABLE).sort((a, b) => b.length - a.length)
const DEFAULT_PRICE = PRICE_TABLE['deepseek-flash']

/**
 * Before the off-peak split was announced (2026-09-19) each model had one list
 * price, equal to today's off-peak flash/pro rows; a flat rate keeps those days
 * from being priced with a peak multiplier that did not exist yet.
 */
const FLAT_PRICE_FROM = '2026-09-29'
const FLAT_TABLE = {
  'deepseek-v4-flash-vision-exp': { hit: 0.05, miss: 1.5, out: 4.5 },
  'deepseek-v4-flash': { hit: 0.05, miss: 1.5, out: 4.5 },
  'deepseek-v4-pro': { hit: 0.15, miss: 4.5, out: 13.5 },
}
const FLAT_KEYS = Object.keys(FLAT_TABLE).sort((a, b) => b.length - a.length)
const FLAT_DEFAULT = FLAT_TABLE['deepseek-v4-flash']

/** Peak hours in Beijing time: 09:00-12:00 and 14:00-18:00, Monday to Friday. */
const PEAK_HOURS = [
  [9, 12],
  [14, 18],
]
/** Weekends became valley time on 2026-08-23 00:00 Beijing time. */
const WEEKEND_VALLEY_FROM = Date.UTC(2026, 7, 22, 16, 0, 0)
/** Chinese public holidays became valley time on 2026-09-19 00:00 Beijing time. */
const HOLIDAY_VALLEY_FROM = Date.UTC(2026, 8, 18, 16, 0, 0)
/** 2026 statutory holidays (dates only); 2027 needs next year's State Council list. */
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
  '2026-10-06', '2026-10-07',
])

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const num = (value) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

const dayKey = (ms) => dayFormat.format(new Date(ms))

const priceFor = (model, date) => {
  const name = String(model ?? '').toLowerCase()
  if (typeof date === 'string' && date < FLAT_PRICE_FROM) {
    for (const key of FLAT_KEYS) {
      if (name.includes(key)) {
        const flat = FLAT_TABLE[key]
        return { hit: [flat.hit, flat.hit], miss: [flat.miss, flat.miss], out: [flat.out, flat.out] }
      }
    }
    return { hit: [FLAT_DEFAULT.hit, FLAT_DEFAULT.hit], miss: [FLAT_DEFAULT.miss, FLAT_DEFAULT.miss], out: [FLAT_DEFAULT.out, FLAT_DEFAULT.out] }
  }
  for (const key of PRICE_KEYS) {
    if (name.includes(key)) return PRICE_TABLE[key]
  }
  return DEFAULT_PRICE
}

const peakAt = (ms) => {
  const beijing = new Date(ms + 8 * 3600 * 1000)
  if (ms >= WEEKEND_VALLEY_FROM) {
    const weekday = beijing.getUTCDay()
    if (weekday === 0 || weekday === 6) return false
  }
  if (ms >= HOLIDAY_VALLEY_FROM && HOLIDAYS.has(beijing.toISOString().slice(0, 10))) return false
  const hour = beijing.getUTCHours()
  for (const [start, end] of PEAK_HOURS) {
    if (hour >= start && hour < end) return true
  }
  return false
}

/** Decompress a concatenation of zstd frames (one per persisted log line). */
const zstdAll = (buffer) => {
  const starts = []
  let index = 0
  while ((index = buffer.indexOf(ZSTD_MAGIC, index)) !== -1) {
    starts.push(index)
    index += 4
  }
  if (starts.length === 0) return buffer
  const chunks = []
  for (let i = 0; i < starts.length; i += 1) {
    const end = i + 1 < starts.length ? starts[i + 1] : buffer.length
    try {
      chunks.push(zstdDecompressSync(buffer.subarray(starts[i], end)))
    } catch {
      /* a damaged frame must not drop the rest of the session */
    }
  }
  return Buffer.concat(chunks)
}

const discoverSessionFiles = (root) => {
  const found = []
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path, depth + 1)
      } else if (SESSION_NAME.test(entry.name)) {
        found.push(path)
      }
    }
  }
  if (existsSync(root)) walk(root, 0)
  return found
}

/**
 * Parse one log file into `[time, hit, miss, write, out, model]` records.
 * `seq` deduplicates replayed lines inside a single file.
 */
const parseLog = (buffer) => {
  const records = []
  const seen = new Set()
  for (const line of zstdAll(buffer).toString('utf8').split('\n')) {
    if (line === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!record || (record.type !== 'assistant/message' && record.type !== 'compaction/summary')) continue
    const data = record.data
    const usage = data?.usage ?? data?.message?.usage
    if (usage === undefined || usage === null) continue
    const time = Number(record.time)
    if (!Number.isFinite(time)) continue
    const seq = record.seq
    if (seq !== undefined && seq !== null) {
      if (seen.has(seq)) continue
      seen.add(seq)
    }
    const hit = num(usage.cacheReadTokens)
    const miss = num(usage.inputTokens)
    const write = num(usage.cacheWriteTokens)
    const out = num(usage.outputTokens)
    if (hit + miss + write + out === 0) continue
    const model = String(data?.message?.source?.model ?? data?.model ?? 'unknown')
    records.push([time, hit, miss, write, out, model])
  }
  return records
}

const storageDir = (dshHome) => join(dshHome, 'storages', 'dsh-usage-heatmap')
const ledgerPath = (dshHome) => join(storageDir(dshHome), 'ledger.json')
const historyPath = (dshHome) => join(storageDir(dshHome), 'history.json')

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

const writeJson = (file, value) => {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(value))
  } catch {
    /* both files are caches; a failure only costs a rescan */
  }
}

const emptyTier = () => [0, 0, 0, 0, 0]
const addTier = (tier, hit, miss, write, out) => {
  tier[0] += hit
  tier[1] += miss
  tier[2] += write
  tier[3] += out
  tier[4] += 1
}

/** Split one record's usage into the off-peak or peak bucket of its day/model. */
const foldRecord = (days, time, hit, miss, write, out, model, provider) => {
  const date = dayKey(time)
  let day = days.get(date)
  if (day === undefined) {
    day = { models: new Map() }
    days.set(date, day)
  }
  let entry = day.models.get(model)
  if (entry === undefined) {
    entry = { provider, off: emptyTier(), peak: emptyTier() }
    day.models.set(model, entry)
  }
  entry.provider = provider
  addTier(peakAt(time) ? entry.peak : entry.off, hit, miss, write, out)
}

const costOfTier = (tier, price, tierIndex) =>
  (tier[0] * price.hit[tierIndex] + tier[1] * price.miss[tierIndex] + tier[2] * price.miss[tierIndex] + tier[3] * price.out[tierIndex]) /
  1e6

const modelNameOf = (model) => String(model ?? 'unknown')

const roundMoney = (value) => Math.round(value * 1e6) / 1e6

const serializeDays = (days) => {  const out = {}
  for (const [date, day] of days) {
    const models = {}
    for (const [model, entry] of day.models) {
      models[model] = { p: entry.provider, o: entry.off, k: entry.peak }
    }
    out[date] = { m: models }
  }
  return out
}

const deserializeDays = (serialized) => {
  const days = new Map()
  for (const [date, day] of Object.entries(serialized ?? {})) {
    const models = new Map()
    for (const [model, entry] of Object.entries(day.m ?? {})) {
      models.set(model, {
        provider: entry.p ?? 'unknown',
        off: Array.isArray(entry.o) && entry.o.length === 5 ? entry.o : emptyTier(),
        peak: Array.isArray(entry.k) && entry.k.length === 5 ? entry.k : emptyTier(),
      })
    }
    if (models.size > 0) days.set(date, { models })
  }
  return days
}

/** Total tokens of one day entry, used to keep archived days from shrinking. */
const dayTokensOf = (day) => {
  let total = 0
  for (const entry of day.models.values()) {
    for (const tier of [entry.off, entry.peak]) total += tier[0] + tier[1] + tier[2] + tier[3]
  }
  return total
}

const buildPayload = (dshHome) => {
  const root = join(dshHome, 'sessions')
  const files = discoverSessionFiles(root)
  const ledger = readJson(ledgerPath(dshHome), { version: LEDGER_VERSION, files: {} })
  if (ledger.version !== LEDGER_VERSION || typeof ledger.files !== 'object' || ledger.files === null) {
    ledger.files = {}
    ledger.version = LEDGER_VERSION
  }

  const nextFiles = {}
  const allEvents = []
  let scannedFiles = 0
  let changed = false
  for (const path of files) {
    let stat
    try {
      stat = statSync(path)
    } catch {
      continue
    }
    const fingerprint = `${stat.size}:${stat.mtimeMs}`
    const cached = ledger.files[path]
    if (cached !== undefined && cached.fp === fingerprint && Array.isArray(cached.events)) {
      nextFiles[path] = cached
      for (const event of cached.events) allEvents.push(event)
      scannedFiles += 1
      continue
    }
    let events = []
    try {
      events = parseLog(readFileSync(path))
    } catch {
      events = []
    }
    changed = true
    nextFiles[path] = { fp: fingerprint, events }
    for (const event of events) allEvents.push(event)
    scannedFiles += 1
  }
  const known = Object.keys(ledger.files).length
  if (known !== Object.keys(nextFiles).length) changed = true
  if (changed) writeJson(ledgerPath(dshHome), { version: LEDGER_VERSION, files: nextFiles })

  // One API call may be persisted in several logs (legacy + v4 copy, forked seed history).
  const seen = new Set()
  const days = new Map()
  let duplicates = 0
  for (const [time, hit, miss, write, out, model] of allEvents) {
    const key = `${time}|${model}|${hit}|${miss}|${write}|${out}`
    if (seen.has(key)) {
      duplicates += 1
      continue
    }
    seen.add(key)
    foldRecord(days, time, hit, miss, write, out, model, 'unknown')
  }

  // Archived days keep history that no longer exists on disk (log rotation / cleanup).
  const history = readJson(historyPath(dshHome), { version: 1, days: {} })
  const archived = deserializeDays(history.version === 1 ? history.days : undefined)
  for (const [date, archivedDay] of archived) {
    const current = days.get(date)
    if (current === undefined) {
      days.set(date, archivedDay)
    } else if (dayTokensOf(archivedDay) > dayTokensOf(current)) {
      // A log that is temporarily unreadable or not yet written must not shrink an archived day.
      days.set(date, archivedDay)
    }
  }
  const serializedDays = JSON.stringify({ version: 1, days: serializeDays(days) })
  if (serializedDays !== lastHistoryJson) {
    lastHistoryJson = serializedDays
    writeJson(historyPath(dshHome), JSON.parse(serializedDays))
  }

  const result = []
  let totalTokens = 0
  let totalCost = 0
  let totalRequests = 0
  for (const [date, day] of [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const models = []
    let dayTokens = 0
    let dayCost = 0
    let dayRequests = 0
    for (const [model, entry] of day.models) {
      const price = priceFor(model, date)
      const cost = costOfTier(entry.off, price, 0) + costOfTier(entry.peak, price, 1)
      const tokens = entry.off[0] + entry.off[1] + entry.off[2] + entry.off[3] + entry.peak[0] + entry.peak[1] + entry.peak[2] + entry.peak[3]
      const requests = entry.off[4] + entry.peak[4]
      models.push({ model: modelNameOf(model), provider: entry.provider, tokens, cost: roundMoney(cost), requests })
      dayTokens += tokens
      dayCost += cost
      dayRequests += requests
    }
    models.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
    result.push({ date, tokens: dayTokens, cost: roundMoney(dayCost), requests: dayRequests, models })
    totalTokens += dayTokens
    totalCost += dayCost
    totalRequests += dayRequests
  }

  return {
    ok: true,
    currency: CURRENCY,
    timezone: TIME_ZONE,
    generatedAt: Date.now(),
    source: { sessionsRoot: root, files: scannedFiles, records: seen.size, duplicates },
    range: { first: result[0]?.date ?? null, last: result.at(-1)?.date ?? null },
    totals: { tokens: totalTokens, cost: roundMoney(totalCost), requests: totalRequests },
    pricing: {
      source: PRICING_SOURCE,
      tableUpdated: TABLE_UPDATED,
      currency: CURRENCY,
      unit: 'per 1M tokens',
      peakRule:
        'Beijing time Mon-Fri 09:00-12:00 and 14:00-18:00 are peak; weekends and CN public holidays are off-peak; peak is 2x off-peak',
      note: 'Costs are estimates from list prices; historical price changes may shift older days.',
    },
    days: result,
  }
}

let cache = { key: null, at: 0, payload: null }
/** A build already in flight, shared by concurrent polls instead of rescanning twice. */
let building = null
/** Last history payload written, so an unchanged archive is not rewritten every poll. */
let lastHistoryJson = null

const fingerprintOf = (dshHome) => {
  const root = join(dshHome, 'sessions')
  const parts = []
  for (const path of discoverSessionFiles(root)) {
    try {
      const stat = statSync(path)
      parts.push(`${path}:${stat.size}:${stat.mtimeMs}`)
    } catch {
      /* a session may disappear between listing and stat */
    }
  }
  return parts.join('|')
}

const resolveDshHome = () => {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv
  return join(homedir(), '.dsh')
}

const getPayload = () => {
  const dshHome = resolveDshHome()
  const key = fingerprintOf(dshHome)
  const now = Date.now()
  if (cache.payload !== null && cache.key === key && now - cache.at < FINGERPRINT_TTL_MS) return cache.payload
  if (building !== null) return building
  building = Promise.resolve()
    .then(() => buildPayload(dshHome))
    .then((payload) => {
      cache = { key, at: Date.now(), payload }
      return payload
    })
    .finally(() => {
      building = null
    })
  return building
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })

export function apply(ctx) {
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/api/usage-heatmap',
      resource: async () => {
        try {
          return json(await getPayload())
        } catch (error) {
          return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500)
        }
      },
    }),
  )
  // Warm the aggregate once so the first browser poll does not wait for a full rescan.
  ctx.effect(() => {
    const timer = setTimeout(() => {
      void Promise.resolve(getPayload()).catch(() => {
        /* the route retries on demand */
      })
    }, 2500)
    return () => clearTimeout(timer)
  })
}
