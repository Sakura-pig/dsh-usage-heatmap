/**
 * Usage heatmap (dsh half).
 *
 * Reads this machine's DSH session logs under `$DSH_HOME/sessions`, folds every
 * assistant usage record into per-day token and money aggregates, and serves them
 * to the browser client at `GET /api/usage-heatmap`.
 *
 * Counting rules:
 * - A record is identified by (time, model, usage). The same API call can appear in
 *   a legacy log and its v4 copy, and a forked Session replays its parent's history
 *   into a new log; deduplicating by that key counts each call once.
 * - Money is resolved per provider route and model. Routes without a price (local
 *   servers, subscription plans, unknown vendors) contribute tokens only, so the
 *   panel never invents an amount for them.
 * - Peak and off-peak hours follow the route profile: a reseller such as Alibaba
 *   Bailian cuts the day differently from DeepSeek.
 * - Nothing leaves the machine: this half makes no network request, and the
 *   optional coupon row reads a sibling plugin's same-origin route.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { zstdDecompressSync } from 'node:zlib'

export const inject = ['webServer']

/** Session files written by DSH: `session.jsonl.zstd` and `session.v4.jsonl.zstd`. */
const SESSION_NAME = /^session(\.v\d+)?\.jsonl(\.zstd)?$/
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const TIME_ZONE = 'Asia/Shanghai'
const MAX_DEPTH = 4
/** Cache the built payload while the scanned file fingerprints stay the same. */
const FINGERPRINT_TTL_MS = 15000
const LEDGER_VERSION = 4
// v3: peak and off-peak buckets follow the route profile, not one global rule.
const HISTORY_VERSION = 3

const PRICING_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'
const TABLE_UPDATED = '2026-12-07'

/** DeepSeek official CNY list prices, per 1M tokens (off-peak / peak). */
const DEEPSEEK_FLASH = {
  off: { hit: 0.02, miss: 1, out: 4 },
  peak: { hit: 0.04, miss: 2, out: 8 },
  /** One flat list price applied before the off-peak split was announced. */
  flatBefore: '2026-09-29',
  flat: { hit: 0.05, miss: 1.5, out: 4.5 },
  currency: 'CNY',
  quality: 'official',
  source: PRICING_SOURCE,
}
const DEEPSEEK_PRO = {
  off: { hit: 0.15, miss: 4.5, out: 13.5 },
  peak: { hit: 0.3, miss: 9, out: 27 },
  flatBefore: '2026-09-29',
  flat: { hit: 0.15, miss: 4.5, out: 13.5 },
  currency: 'CNY',
  quality: 'official',
  source: PRICING_SOURCE,
}

/**
 * Built-in price table. `match` tests the lower-cased model id; the first entry
 * that matches wins. `quality: 'official'` means the vendor's own list price,
 * `'reference'` means a list price collected from the vendor's pricing page and
 * shown to the user as an estimate.
 */
const BUILTIN_PRICES = [
  {
    match: /^deepseek-(v4-)?pro/,
    label: 'DeepSeek',
    ...DEEPSEEK_PRO,
  },
  {
    // DeepSeek official and Alibaba Bailian list the same rates for this model;
    // the seller (route profile) decides which time-of-day rule applies.
    match: /^deepseek-v4\.1-flash/,
    label: 'DeepSeek',
    ...DEEPSEEK_FLASH,
  },
  {
    match: /^deepseek-(v4-)?flash/,
    label: 'DeepSeek',
    ...DEEPSEEK_FLASH,
  },
]

/**
 * Reference prices collected from vendor pricing pages on 2026-12-07. `quality`
 * 'reference' means the panel shows the amount as an estimate. Rates are per 1M
 * tokens; `write` defaults to the miss price when a vendor charges cache writes
 * differently. Context-tier prices use the shortest-context tier.
 */
const REFERENCE_PRICES = [
  // OpenAI (USD)
  { match: /^gpt-6\.2-astra/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/api/', off: { hit: 0.8, miss: 8, out: 40, write: 10 } },
  { match: /^gpt-6-astra/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/index/gpt-6-astra/', off: { hit: 1, miss: 10, out: 50, write: 12.5 } },
  { match: /^gpt-6\.1-sol/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/index/introducing-gpt-6-1-sol/', off: { hit: 0.1, miss: 2, out: 10, write: 2.5 } },
  { match: /^gpt-6\.2-sol/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/api/', off: { hit: 0.2, miss: 2, out: 10, write: 2.5 } },
  { match: /^gpt-6\.1-terra/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/api/', off: { hit: 0.1, miss: 1, out: 5, write: 1.25 } },
  { match: /^gpt-6-luna/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/api/', off: { hit: 0.01, miss: 0.1, out: 0.5, write: 0.125 } },
  { match: /^gpt-5\.6-sol/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/index/gpt-5-6/', off: { hit: 0.5, miss: 5, out: 30, write: 6.25 } },
  { match: /^gpt-5\.6-terra/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/index/gpt-5-6/', off: { hit: 0.25, miss: 2.5, out: 15, write: 3.125 } },
  { match: /^gpt-5\.6-luna/, label: 'OpenAI', currency: 'USD', quality: 'reference', source: 'https://openai.com/index/gpt-5-6/', off: { hit: 0.1, miss: 1, out: 6, write: 1.25 } },
  // Anthropic (USD)
  { match: /^claude-fable-5\.2/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.2, miss: 8, out: 40, write: 10 } },
  { match: /^claude-opus-5\.5/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.2, miss: 4, out: 20, write: 5 } },
  { match: /^claude-sonnet-5\.5/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.1, miss: 2, out: 10, write: 2.5 } },
  { match: /^claude-haiku-5\.5/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.01, miss: 0.1, out: 0.5, write: 0.125 } },
  { match: /^claude-opus-5/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.5, miss: 5, out: 25, write: 6.25 } },
  { match: /^claude-sonnet-5/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.2, miss: 2, out: 10, write: 2.5 } },
  { match: /^claude-haiku-4\.5/, label: 'Anthropic', currency: 'USD', quality: 'reference', source: 'https://claude.com/pricing#api', off: { hit: 0.1, miss: 1, out: 5, write: 1.25 } },
  // Zhipu GLM (CNY)
  { match: /^glm-5\.3-flashx/, label: 'Zhipu', currency: 'CNY', quality: 'reference', source: 'https://docs.bigmodel.cn/cn/guide/start/pricing.md', off: { hit: 0.57, miss: 2, out: 7, write: 0 } },
  { match: /^glm-5\.3-flash/, label: 'Zhipu', currency: 'CNY', quality: 'reference', source: 'https://docs.bigmodel.cn/cn/guide/start/pricing.md', off: { hit: 0.23, miss: 0.8, out: 2.8, write: 0 } },
  { match: /^glm-5\.[234]/, label: 'Zhipu', currency: 'CNY', quality: 'reference', source: 'https://docs.bigmodel.cn/cn/guide/start/pricing.md', off: { hit: 2, miss: 8, out: 28, write: 0 } },
  { match: /^glm-5\.1/, label: 'Zhipu', currency: 'CNY', quality: 'reference', source: 'https://docs.bigmodel.cn/cn/guide/start/pricing.md', off: { hit: 1.3, miss: 6, out: 24, write: 0 } },
  { match: /^glm-4\.7/, label: 'Zhipu', currency: 'CNY', quality: 'reference', source: 'https://docs.bigmodel.cn/cn/guide/start/pricing.md', off: { hit: 0.4, miss: 2, out: 8, write: 0 } },
  { match: /^glm-4\.6v/, label: 'Zhipu', currency: 'CNY', quality: 'reference', source: 'https://docs.bigmodel.cn/cn/guide/start/pricing.md', off: { hit: 0.2, miss: 1, out: 3, write: 0 } },
  // Alibaba Qwen (CNY)
  { match: /^qwen4-max/, label: 'Alibaba', currency: 'CNY', quality: 'reference', source: 'https://help.aliyun.com/zh/model-studio/model-pricing', off: { hit: 1, miss: 10, out: 30, write: 12.5 } },
  { match: /^qwen3\.8-max/, label: 'Alibaba', currency: 'CNY', quality: 'reference', source: 'https://help.aliyun.com/zh/model-studio/model-pricing', off: { hit: 1.2, miss: 12, out: 36, write: 15 } },
  { match: /^qwen3\.7-plus/, label: 'Alibaba', currency: 'CNY', quality: 'reference', source: 'https://help.aliyun.com/zh/model-studio/model-pricing', off: { hit: 0.2, miss: 2, out: 8, write: 2.5 } },
  { match: /^qwen3\.8-flash/, label: 'Alibaba', currency: 'CNY', quality: 'reference', source: 'https://help.aliyun.com/zh/model-studio/model-pricing', off: { hit: 0.08, miss: 0.8, out: 2.7, write: 1 } },
  // Moonshot Kimi (CNY)
  { match: /^kimi-k3\.1-pro-highspeed/, label: 'Moonshot', currency: 'CNY', quality: 'reference', source: 'https://platform.kimi.com/pricing', off: { hit: 1.3, miss: 26, out: 136, write: 26 } },
  { match: /^kimi-k3\.1-pro/, label: 'Moonshot', currency: 'CNY', quality: 'reference', source: 'https://platform.kimi.com/pricing', off: { hit: 1.3, miss: 13, out: 68, write: 13 } },
  { match: /^kimi-k3/, label: 'Moonshot', currency: 'CNY', quality: 'reference', source: 'https://platform.kimi.com/pricing', off: { hit: 2, miss: 20, out: 100, write: 20 } },
  // ByteDance Doubao (CNY)
  { match: /^doubao-seed-2\.1-pro/, label: 'ByteDance', currency: 'CNY', quality: 'reference', source: 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh', off: { hit: 1.2, miss: 6, out: 30 } },
  { match: /^doubao-seed-2\.1-lite/, label: 'ByteDance', currency: 'CNY', quality: 'reference', source: 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh', off: { hit: 0.16, miss: 0.8, out: 2.7 } },
  { match: /^doubao-seed-2\.0-pro/, label: 'ByteDance', currency: 'CNY', quality: 'reference', source: 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh', off: { hit: 0.64, miss: 3.2, out: 16 } },
  { match: /^doubao-seed-2\.0-mini/, label: 'ByteDance', currency: 'CNY', quality: 'reference', source: 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh', off: { hit: 0.04, miss: 0.2, out: 2 } },
  // MiniMax (CNY)
  { match: /^minimax-m4/, label: 'MiniMax', currency: 'CNY', quality: 'reference', source: 'https://platform.minimax.cn/docs/pricing/overview', off: { hit: 0.3, miss: 5, out: 20 } },
  { match: /^minimax-m3\.1-flash/, label: 'MiniMax', currency: 'CNY', quality: 'reference', source: 'https://platform.minimax.cn/docs/pricing/overview', off: { hit: 0.1, miss: 1, out: 4 } },
  { match: /^minimax-m3/, label: 'MiniMax', currency: 'CNY', quality: 'reference', source: 'https://platform.minimax.cn/docs/pricing/overview', off: { hit: 0.42, miss: 2.1, out: 8.4 } },
  // Baidu ERNIE (CNY); its 08:00-22:00 peak window is not modelled, the flat price is used
  { match: /^ernie-5\.5-flash/, label: 'Baidu', currency: 'CNY', quality: 'reference', source: 'https://cloud.baidu.com/doc/qianfan/s/wmh4sv6ya', off: { hit: 0.2, miss: 2, out: 8 } },
]

/** Vendors recognized for labeling even without a price row. */
const VENDORS = [
  { match: /^deepseek/, vendor: 'DeepSeek', currency: 'CNY' },
  { match: /^(gpt|o[1-9]|chatgpt)/, vendor: 'OpenAI', currency: 'USD' },
  { match: /^claude/, vendor: 'Anthropic', currency: 'USD' },
  { match: /^gemini/, vendor: 'Google', currency: 'USD' },
  { match: /^glm|^chatglm/, vendor: 'Zhipu', currency: 'CNY' },
  { match: /^qwen|^qwq|^tongyi/, vendor: 'Alibaba', currency: 'CNY' },
  { match: /^(kimi|moonshot)/, vendor: 'Moonshot', currency: 'CNY' },
  { match: /^(doubao|seed)/, vendor: 'ByteDance', currency: 'CNY' },
  { match: /^minimax|^abab/, vendor: 'MiniMax', currency: 'CNY' },
  { match: /^(ernie|wenxin)/, vendor: 'Baidu', currency: 'CNY' },
  { match: /^(grok)/, vendor: 'xAI', currency: 'USD' },
  { match: /^(mistral|mixtral|codestral)/, vendor: 'Mistral', currency: 'EUR' },
]

/**
 * Provider profiles: one entry per billing route family. Every entry has the same
 * shape, so adding a vendor is a data change rather than a new code path:
 *
 *   id        stable key reported in `pricing.providers`
 *   match     tests the route name from `message.source.provider`
 *   label     vendor shown in the day detail
 *   currency  settlement currency of the route
 *   source    page the rates and the time window come from
 *   updated   date the rates were collected
 *   peak      time-of-day rule, dispatched by `kind` through `PEAK_RULES`
 *   voucher   true when an Alibaba Cloud voucher can pay for this route
 *   prices    optional route rates; a model missing here keeps its global row and
 *             is labelled an estimate, because the two vendors' rates are then not
 *             known to be equal
 */
const PEAK_RULES = {
  /** Peak inside the listed Beijing-time windows; weekends and holidays may be exempt. */
  'vendor-windows': ({ ms, hour, beijing, rule }) => {
    if (ms >= rule.weekendValleyFrom) {
      const weekday = beijing.getUTCDay()
      if (weekday === 0 || weekday === 6) return false
    }
    if (ms >= rule.holidayValleyFrom && rule.holidays.has(beijing.toISOString().slice(0, 10))) return false
    for (const [start, end] of rule.windows) {
      if (hour >= start && hour < end) return true
    }
    return false
  },
  /** One contiguous off-peak block per day; every other hour is peak, with no exemptions. */
  'off-peak-window': ({ hour, rule }) => {
    const { start, end } = rule.window
    const offPeak = start <= end ? hour >= start && hour < end : hour >= start || hour < end
    return !offPeak
  },
}

const DEEPSEEK_PROFILE = {
  id: 'deepseek',
  match: /^deepseek/i,
  label: 'DeepSeek',
  currency: 'CNY',
  source: PRICING_SOURCE,
  updated: TABLE_UPDATED,
  peak: {
    kind: 'vendor-windows',
    windows: [
      [9, 12],
      [14, 18],
    ],
    /** Weekends became valley time on 2026-08-23 00:00 Beijing time. */
    weekendValleyFrom: Date.UTC(2026, 7, 22, 16, 0, 0),
    /** Chinese public holidays became valley time on 2026-09-19 00:00 Beijing time. */
    holidayValleyFrom: Date.UTC(2026, 8, 18, 16, 0, 0),
    /** 2026 statutory holidays; 2027 needs next year's State Council list. */
    holidays: new Set([
      '2026-01-01', '2026-01-02', '2026-01-03',
      '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
      '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
      '2026-04-04', '2026-04-05', '2026-04-06',
      '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
      '2026-06-19', '2026-06-20', '2026-06-21',
      '2026-09-25', '2026-09-26', '2026-09-27',
      '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
      '2026-10-06', '2026-10-07',
    ]),
  },
}

const ALIBABA_PROFILE = {
  id: 'alibaba',
  match: /^(qianwen|aliyun|bailian|dashscope)/i,
  label: 'Alibaba',
  currency: 'CNY',
  source: 'https://docs.bailian.console.aliyun.com/zh/model-studio/deepseek-v4-1-flash.md',
  updated: '2026-12-16',
  voucher: true,
  /** Off-peak 22:00-08:00 Beijing time every day; weekends and holidays are not exempt. */
  peak: { kind: 'off-peak-window', window: { start: 22, end: 8 } },
  prices: [
    {
      match: /^deepseek-v4\.1-flash/i,
      off: { hit: 0.02, miss: 1, out: 4 },
      peak: { hit: 0.04, miss: 2, out: 8 },
      quality: 'official',
    },
  ],
}

const PROFILES = [DEEPSEEK_PROFILE, ALIBABA_PROFILE]

/** Explicit route family of a route name, or undefined when it has no profile of its own. */
const matchProfile = (provider) => {
  const name = String(provider ?? '')
  for (const profile of PROFILES) {
    if (profile.match.test(name)) return profile
  }
  return undefined
}

/** Peak rule of a route: its own profile when it has one, else the vendor default. */
const peakRuleOf = (provider) => (matchProfile(provider) ?? DEEPSEEK_PROFILE).peak

/** Route rate row for one model, or undefined when the route did not publish one. */
const profilePriceFor = (profile, model) => {
  if (profile === undefined || !Array.isArray(profile.prices)) return undefined
  const name = String(model ?? '').toLowerCase()
  for (const entry of profile.prices) {
    if (entry.match.test(name)) return entry
  }
  return undefined
}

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

/** One time-of-day evaluation, shared by the fold and by `pricing.providers`. */
const peakAt = (ms, rule) => {
  const evaluate = rule === undefined ? undefined : PEAK_RULES[rule.kind]
  if (evaluate === undefined) return false
  const beijing = new Date(ms + 8 * 3600 * 1000)
  return evaluate({ ms, hour: beijing.getUTCHours(), beijing, rule })
}

const matchVendor = (model) => {
  const name = String(model ?? '').toLowerCase()
  for (const entry of VENDORS) {
    if (entry.match.test(name)) return entry
  }
  return { vendor: 'Unknown', currency: null }
}

const matchPattern = (pattern, model) => {
  const name = String(model ?? '').toLowerCase()
  const text = String(pattern ?? '').toLowerCase().trim()
  if (text === '') return false
  if (text.startsWith('*') && text.endsWith('*')) return name.includes(text.slice(1, -1))
  if (text.startsWith('*')) return name.endsWith(text.slice(1))
  if (text.endsWith('*')) return name.startsWith(text.slice(0, -1))
  return name === text
}

/** Pick the built-in rate row for a model, or undefined. */
const builtinFor = (model) => {
  const name = String(model ?? '').toLowerCase()
  for (const entry of BUILTIN_PRICES) {
    if (entry.match.test(name)) return entry
  }
  for (const entry of REFERENCE_PRICES) {
    if (entry.match.test(name)) return entry
  }
  return undefined
}

const normalizeRate = (rate) => {
  if (rate === undefined || rate === null) return undefined
  const hit = Number(rate.hit)
  const miss = Number(rate.miss)
  const out = Number(rate.out)
  if (![hit, miss, out].every((value) => Number.isFinite(value) && value >= 0)) return undefined
  const write = Number(rate.write)
  return Number.isFinite(write) && write >= 0 ? { hit, miss, out, write } : { hit, miss, out }
}

/**
 * Specificity of a configured price pattern for one model: exact 4, prefix/suffix
 * 3, contains 1, no match -1. Longer literals win ties so `gpt-6.2-astra` beats
 * `gpt-*` regardless of the order the keys appear in configuration.
 */
const patternRank = (pattern, name) => {
  const text = String(pattern ?? '').toLowerCase().trim()
  if (text === '') return -1
  if (!text.includes('*')) return text === name ? 4 : -1
  const core = text.replace(/\*/g, '')
  if (core === '') return -1
  const base = text.startsWith('*') && text.endsWith('*') ? 1 : 3
  const matched =
    text.startsWith('*') && text.endsWith('*')
      ? name.includes(core)
      : text.startsWith('*')
        ? name.endsWith(core)
        : name.startsWith(core)
  return matched ? base + core.length / 1000 : -1
}

const userPriceFor = (cfg, provider, model) => {
  const prices = cfg.prices
  if (prices === undefined || prices === null || typeof prices !== 'object') return undefined
  const name = String(model ?? '').toLowerCase()
  let best
  let bestRank = -1
  for (const [pattern, entry] of Object.entries(prices)) {
    if (entry === null || typeof entry !== 'object') continue
    if (entry.provider !== undefined && entry.provider !== provider) continue
    const rank = patternRank(pattern, name)
    if (rank <= bestRank) continue
    const rate = normalizeRate({ hit: entry.hit, miss: entry.miss, out: entry.out })
    if (rate === undefined) continue
    bestRank = rank
    best = {
      rate,
      currency: typeof entry.currency === 'string' && entry.currency !== '' ? entry.currency : 'CNY',
      peak: entry.peak === true,
      quality: 'user',
      label: typeof entry.label === 'string' ? entry.label : undefined,
    }
  }
  return best
}

/**
 * Resolve how one (provider, model) contributes money for one day.
 * Returns `{ kind, quality, currency, peak, scale, rates, vendor }`; `rates: null`
 * means tokens only for that route, so no amount is invented.
 */
const resolveMoney = (cfg, provider, model, date) => {
  const profile = matchProfile(provider)
  const vendor = profile !== undefined ? profile.label : matchVendor(model).vendor
  const providerCfg = cfg.providers?.[provider]
  const planKind =
    providerCfg !== null && typeof providerCfg === 'object' ? providerCfg.kind : undefined
  if (planKind === 'subscription' || planKind === 'self-hosted') {
    return { kind: planKind, quality: 'none', currency: null, peak: false, scale: 1, rates: null, vendor }
  }

  const user = userPriceFor(cfg, provider, model)
  const own = user === undefined ? profilePriceFor(profile, model) : undefined
  const builtin = user === undefined && own === undefined ? builtinFor(model) : undefined

  let rates
  let currency
  let peak = false
  let quality
  if (user !== undefined) {
    rates = { off: user.rate }
    currency = user.currency
    quality = 'user'
  } else if (own !== undefined) {
    rates = { off: own.off }
    if (own.peak !== undefined) {
      rates.peak = own.peak
      peak = true
    }
    currency = profile.currency ?? 'CNY'
    quality = own.quality ?? 'official'
  } else if (builtin !== undefined) {
    currency = profile?.currency ?? builtin.currency
    // A global price row reused on another vendor's route is not that vendor's
    // published rate, so it is presented as an estimate.
    quality = profile !== undefined ? 'reference' : builtin.quality
    if (typeof builtin.flatBefore === 'string' && date < builtin.flatBefore) {
      rates = { off: builtin.flat }
    } else {
      rates = { off: builtin.off }
      if (builtin.peak !== undefined) {
        rates.peak = builtin.peak
        peak = true
      }
    }
  } else {
    return { kind: 'unpriced', quality: 'none', currency: null, peak: false, scale: 1, rates: null, vendor }
  }

  let scale = 1
  if (providerCfg !== null && typeof providerCfg === 'object') {
    if (typeof providerCfg.currency === 'string' && providerCfg.currency !== '') currency = providerCfg.currency
    if (typeof providerCfg.peak === 'boolean') {
      peak = providerCfg.peak
      if (!peak) rates = { off: rates.off }
    }
    if (providerCfg.kind === 'relay') quality = 'reference'
    const configuredScale = Number(providerCfg.scale)
    if (Number.isFinite(configuredScale) && configuredScale > 0) scale = configuredScale
  }

  return { kind: 'metered', quality, currency, peak, scale, rates, vendor }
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
 * Parse one log file into `[time, hit, miss, write, out, model, provider]` records.
 * `seq` deduplicates replayed lines inside a single file.
 */
const parseLog = (buffer) => {
  const records = []
  const seen = new Set()
  const ignored = { invalidJson: 0, noTime: 0, zeroTokens: 0 }
  for (const line of zstdAll(buffer).toString('utf8').split('\n')) {
    if (line === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      ignored.invalidJson += 1
      continue
    }
    if (!record || (record.type !== 'assistant/message' && record.type !== 'compaction/summary')) continue
    const data = record.data
    const usage = data?.usage ?? data?.message?.usage
    if (usage === undefined || usage === null) continue
    const time = Number(record.time)
    if (!Number.isFinite(time)) {
      ignored.noTime += 1
      continue
    }
    const seq = record.seq
    if (seq !== undefined && seq !== null) {
      if (seen.has(seq)) continue
      seen.add(seq)
    }
    const hit = num(usage.cacheReadTokens)
    const miss = num(usage.inputTokens)
    const write = num(usage.cacheWriteTokens)
    const out = num(usage.outputTokens)
    if (hit + miss + write + out === 0) {
      ignored.zeroTokens += 1
      continue
    }
    const model = String(data?.message?.source?.model ?? data?.model ?? 'unknown')
    const provider = String(data?.message?.source?.provider ?? data?.provider ?? 'unknown')
    records.push([time, hit, miss, write, out, model, provider])
  }
  return { records, ignored }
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

/**
 * Replace a cache file atomically: write a sibling temporary file, then rename it
 * over the target. A crash or a full disk leaves the previous file intact instead
 * of a truncated JSON document.
 */
const writeJson = (file, value) => {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(temp, JSON.stringify(value))
    renameSync(temp, file)
    return true
  } catch {
    try {
      if (existsSync(temp)) unlinkSync(temp)
    } catch {
      /* best-effort cleanup */
    }
    return false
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

const modelKey = (provider, model) => `${provider}\u0000${model}`

/**
 * Split one record's usage into the off-peak or peak bucket of its day/model.
 * The bucket follows the route profile, because the route decides when peak
 * hours are, not the model.
 */
const foldRecord = (days, time, hit, miss, write, out, model, provider) => {
  const date = dayKey(time)
  let day = days.get(date)
  if (day === undefined) {
    day = { models: new Map() }
    days.set(date, day)
  }
  const key = modelKey(provider, model)
  let entry = day.models.get(key)
  if (entry === undefined) {
    entry = { model, provider, off: emptyTier(), peak: emptyTier() }
    day.models.set(key, entry)
  }
  addTier(peakAt(time, peakRuleOf(provider)) ? entry.peak : entry.off, hit, miss, write, out)
}

const serializeDays = (days) => {
  const out = {}
  for (const [date, day] of days) {
    const models = {}
    for (const [key, entry] of day.models) {
      // `r: 'legacy'` marks a bucket split that predates route profiles; it is
      // kept so the split is never mistaken for a route-rule split.
      models[key] = {
        m: entry.model,
        p: entry.provider,
        o: entry.off,
        k: entry.peak,
        ...(entry.legacy === true ? { r: 'legacy' } : {}),
      }
    }
    out[date] = { m: models }
  }
  return out
}

/**
 * Rebuild the day map from an archive. `legacy` marks entries read from a
 * version 1 or 2 archive: their off/peak buckets were folded with the old global
 * DeepSeek rule, before peak hours belonged to the route.
 */
const deserializeDays = (serialized, legacy = false) => {
  const days = new Map()
  for (const [date, day] of Object.entries(serialized ?? {})) {
    const models = new Map()
    for (const [key, entry] of Object.entries(day.m ?? {})) {
      const rawModel = typeof entry.m === 'string' ? entry.m : key.includes('\u0000') ? key.split('\u0000')[1] : key
      const rawProvider = typeof entry.p === 'string' ? entry.p : key.includes('\u0000') ? key.split('\u0000')[0] : 'unknown'
      models.set(modelKey(rawProvider, rawModel), {
        model: rawModel,
        provider: rawProvider,
        off: Array.isArray(entry.o) && entry.o.length === 5 ? entry.o : emptyTier(),
        peak: Array.isArray(entry.k) && entry.k.length === 5 ? entry.k : emptyTier(),
        legacy: legacy || entry.r === 'legacy',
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

const roundMoney = (value) => Math.round(value * 1e6) / 1e6

/** Cost of one usage tier at one rate, in the rate's currency. */
const tierCost = (tier, rate) =>
  (tier[0] * rate.hit + tier[1] * rate.miss + tier[2] * (rate.write ?? rate.miss) + tier[3] * rate.out) / 1e6

/** Route of the sibling `dsh-aliyun-coupon` plugin, read from the same origin. */
const COUPON_ROUTE = '/api/dsh-aliyun-coupon/overview'

/**
 * Normalise the optional `coupon` config block. The heatmap never talks to
 * Alibaba itself: the browser asks the sibling plugin for its cached snapshot
 * and hides the row when that plugin is absent or unconfigured.
 */
const normalizeCoupon = (raw) => {
  const value = raw !== null && typeof raw === 'object' ? raw : {}
  const requested = typeof value.route === 'string' ? value.route.trim() : ''
  // Same-origin absolute path only. A protocol-relative `//host` or a backslash
  // would resolve to another origin in the browser and contradict the privacy note.
  const route = /^\/(?!\/)/.test(requested) && !requested.includes('\\') ? requested : COUPON_ROUTE
  const providers = Array.isArray(value.providers)
    ? [
        ...new Set(
          value.providers
            .filter((item) => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => item !== ''),
        ),
      ]
    : null
  // Off by default: the integration ships as an interface, not as a visible row.
  return { enabled: value.enabled === true, route, providers }
}

const buildPayload = async (dshHome, cfg) => {
  const root = join(dshHome, 'sessions')
  const files = discoverSessionFiles(root)
  const ledger = readJson(ledgerPath(dshHome), { version: LEDGER_VERSION, files: {} })
  if (ledger.version !== LEDGER_VERSION || typeof ledger.files !== 'object' || ledger.files === null) {
    ledger.files = {}
    ledger.version = LEDGER_VERSION
  }

  const nextFiles = {}
  const allEvents = []
  const ignored = { invalidJson: 0, noTime: 0, zeroTokens: 0 }
  let scannedFiles = 0
  let changed = false
  let processed = 0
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
      for (const key of Object.keys(ignored)) ignored[key] += cached.ignored?.[key] ?? 0
      scannedFiles += 1
      continue
    }
    let parsed = { records: [], ignored: { invalidJson: 0, noTime: 0, zeroTokens: 0 } }
    try {
      parsed = parseLog(readFileSync(path))
    } catch {
      parsed = { records: [], ignored: { invalidJson: 0, noTime: 0, zeroTokens: 0 } }
    }
    changed = true
    nextFiles[path] = { fp: fingerprint, events: parsed.records, ignored: parsed.ignored }
    for (const event of parsed.records) allEvents.push(event)
    for (const key of Object.keys(ignored)) ignored[key] += parsed.ignored[key] ?? 0
    scannedFiles += 1
    // Keep dsh responsive on a first full scan: hand the event loop a turn
    // every few files instead of blocking it for seconds.
    processed += 1
    if (processed % 8 === 0) await new Promise((resolve) => setImmediate(resolve))
  }
  const known = Object.keys(ledger.files).length
  if (known !== Object.keys(nextFiles).length) changed = true
  if (changed) writeJson(ledgerPath(dshHome), { version: LEDGER_VERSION, files: nextFiles })

  // One API call may be persisted in several logs (legacy + v4 copy, forked seed history).
  const seen = new Set()
  const days = new Map()
  let duplicates = 0
  for (const [time, hit, miss, write, out, model, provider] of allEvents) {
    // Provider is part of the identity: the same model can be called through two
    // routes at the same millisecond with identical usage and must count twice.
    const key = `${provider}|${time}|${model}|${hit}|${miss}|${write}|${out}`
    if (seen.has(key)) {
      duplicates += 1
      continue
    }
    seen.add(key)
    foldRecord(days, time, hit, miss, write, out, model, provider)
  }

  // Archived days keep history that no longer exists on disk (log rotation / cleanup).
  const history = readJson(historyPath(dshHome), { version: HISTORY_VERSION, days: {} })
  const knownHistory = [1, 2, HISTORY_VERSION].includes(history.version)
  // A version 1 or 2 archive folded every route with the old global DeepSeek rule.
  const archived = deserializeDays(knownHistory ? history.days : undefined, history.version !== HISTORY_VERSION)
  for (const [date, archivedDay] of archived) {
    const current = days.get(date)
    if (current === undefined) {
      days.set(date, archivedDay)
    } else if (dayTokensOf(archivedDay) > dayTokensOf(current)) {
      // A log that is temporarily unreadable or not yet written must not shrink an archived day.
      days.set(date, archivedDay)
    }
  }
  const serializedDays = JSON.stringify({ version: HISTORY_VERSION, days: serializeDays(days) })
  const historyFile = historyPath(dshHome)
  // Advance the cache only after a successful write, so one failed write does not
  // suppress every later attempt with the same content.
  if (serializedDays !== lastHistoryJson || historyFile !== lastHistoryPath) {
    if (writeJson(historyFile, JSON.parse(serializedDays))) {
      lastHistoryJson = serializedDays
      lastHistoryPath = historyFile
    }
  }

  const result = []
  let totalTokens = 0
  let totalRequests = 0
  let totalTokenOnly = 0
  const totalCosts = {}
  for (const [date, day] of [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const models = []
    const costs = {}
    let dayTokens = 0
    let dayRequests = 0
    let dayTokenOnly = 0
    for (const entry of day.models.values()) {
      const money = resolveMoney(cfg, entry.provider, entry.model, date)
      const tokens =
        entry.off[0] + entry.off[1] + entry.off[2] + entry.off[3] + entry.peak[0] + entry.peak[1] + entry.peak[2] + entry.peak[3]
      const requests = entry.off[4] + entry.peak[4]
      let cost = null
      if (money.rates !== null && money.currency !== null) {
        const off = money.rates.off
        const peakRate = money.peak === true && money.rates.peak !== undefined ? money.rates.peak : off
        cost = (tierCost(entry.off, off) + tierCost(entry.peak, peakRate)) * money.scale
        costs[money.currency] = (costs[money.currency] ?? 0) + cost
      } else {
        dayTokenOnly += tokens
      }
      // An archive folded before route profiles carries the old global split; on a
      // route that now has its own window the amount is shown as an estimate.
      const legacySplit = entry.legacy === true && matchProfile(entry.provider) !== undefined
      models.push({
        model: entry.model,
        provider: entry.provider,
        vendor: money.vendor,
        tokens,
        requests,
        cost: cost === null ? null : { currency: money.currency, amount: roundMoney(cost) },
        quality: legacySplit && money.quality === 'official' ? 'reference' : money.quality,
        kind: money.kind,
      })
      dayTokens += tokens
      dayRequests += requests
    }
    models.sort((a, b) => b.tokens - a.tokens)
    const roundedCosts = {}
    for (const [currency, amount] of Object.entries(costs)) roundedCosts[currency] = roundMoney(amount)
    result.push({
      date,
      tokens: dayTokens,
      requests: dayRequests,
      costs: roundedCosts,
      tokenOnlyTokens: dayTokenOnly,
      models,
    })
    totalTokens += dayTokens
    totalRequests += dayRequests
    totalTokenOnly += dayTokenOnly
    for (const [currency, amount] of Object.entries(costs)) totalCosts[currency] = (totalCosts[currency] ?? 0) + amount
  }

  const plans = {}
  for (const [provider, providerCfg] of Object.entries(cfg.providers ?? {})) {
    if (providerCfg === null || typeof providerCfg !== 'object' || providerCfg.kind !== 'subscription') continue
    const quota = Number(providerCfg.quotaTokensPerMonth)
    plans[provider] = { quotaTokensPerMonth: Number.isFinite(quota) && quota > 0 ? quota : null }
  }
  const roundedTotalCosts = {}
  for (const [currency, amount] of Object.entries(totalCosts)) roundedTotalCosts[currency] = roundMoney(amount)

  // Coupon collaboration: routes handled by a platform profile (currently
  // Alibaba) are the ones an Aliyun voucher can pay for. `providers` in config
  // overrides that auto-detected list.
  const coupon = normalizeCoupon(cfg.coupon)
  const routed = new Set()
  for (const day of result) {
    for (const model of day.models) {
      if (matchProfile(model.provider)?.voucher === true) routed.add(model.provider)
    }
  }
  const couponProviders = coupon.providers ?? [...routed].sort()

  return {
    ok: true,
    timezone: TIME_ZONE,
    generatedAt: Date.now(),
    source: { sessionsRoot: root, files: scannedFiles, records: seen.size, duplicates, ignored },
    range: { first: result[0]?.date ?? null, last: result.at(-1)?.date ?? null },
    plans,
    totals: { tokens: totalTokens, requests: totalRequests, costs: roundedTotalCosts, tokenOnlyTokens: totalTokenOnly },
    integrations: {
      aliyunCoupon: {
        enabled: coupon.enabled,
        route: coupon.route,
        providers: couponProviders,
      },
    },
    pricing: {
      source: PRICING_SOURCE,
      tableUpdated: TABLE_UPDATED,
      // One entry per route family, all with the same shape.
      providers: PROFILES.map((profile) => ({
        id: profile.id,
        match: String(profile.match),
        label: profile.label,
        currency: profile.currency,
        source: profile.source,
        updated: profile.updated,
        peak:
          profile.peak.kind === 'off-peak-window'
            ? { kind: profile.peak.kind, window: profile.peak.window }
            : { kind: profile.peak.kind, windows: profile.peak.windows },
        prices: (profile.prices ?? []).map((entry) => String(entry.match)),
      })),
      peakRule:
        'DeepSeek routes: Beijing time Mon-Fri 09:00-12:00 and 14:00-18:00 are peak; weekends and CN public holidays are off-peak; peak is 2x off-peak. Alibaba routes (qianwen, aliyun, bailian, dashscope): 22:00-08:00 Beijing time is off-peak, every other hour is peak; weekends and holidays are not exempt.',
      qualityLabels: {
        official: 'vendor list price',
        reference: 'vendor list price, shown as an estimate',
        user: 'user-configured price',
        none: 'no price configured',
      },
    },
    days: result,
  }
}

let cache = { key: null, cfgKey: null, at: 0, payload: null }
/** A build already in flight, shared by concurrent polls instead of rescanning twice. */
let building = null
let buildingCfgKey = null
/** Last history payload written, so an unchanged archive is not rewritten every poll. */
let lastHistoryJson = null
let lastHistoryPath = null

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

const getPayload = (cfg) => {
  const dshHome = resolveDshHome()
  const key = fingerprintOf(dshHome)
  const cfgKey = JSON.stringify(cfg ?? null)
  const now = Date.now()
  if (
    cache.payload !== null &&
    cache.key === key &&
    cache.cfgKey === cfgKey &&
    now - cache.at < FINGERPRINT_TTL_MS
  ) {
    return cache.payload
  }
  if (building !== null && buildingCfgKey === cfgKey) return building
  buildingCfgKey = cfgKey
  building = Promise.resolve()
    .then(() => buildPayload(dshHome, cfg))
    .then((payload) => {
      cache = { key, cfgKey, at: Date.now(), payload }
      return payload
    })
    .finally(() => {
      building = null
      buildingCfgKey = null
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

export function apply(ctx, config) {
  const cfg = config !== null && typeof config === 'object' ? config : {}
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/api/usage-heatmap',
      resource: async () => {
        try {
          return json(await getPayload(cfg))
        } catch (error) {
          return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500)
        }
      },
    }),
  )
  // Warm the aggregate once so the first browser poll does not wait for a full rescan.
  ctx.effect(() => {
    const timer = setTimeout(() => {
      void Promise.resolve(getPayload(cfg)).catch(() => {
        /* the route retries on demand */
      })
    }, 2500)
    return () => clearTimeout(timer)
  })
}
