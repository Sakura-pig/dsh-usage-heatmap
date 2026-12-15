/**
 * Usage heatmap (browser half).
 *
 * A month-calendar heat map for the left sidebar: one square per day with the day
 * number, colored by the chosen dimension (tokens or estimated CNY). Selecting a
 * day swaps the grid for that day's models and cost. Data comes from the host half
 * at `GET /api/usage-heatmap`; nothing is uploaded.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-usage-heatmap',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const SLOT = 'sidebar.footer.action'
    const ENTRY = 'usage-heatmap'
    const STORAGE_PALETTE = 'dsh-usage-heatmap.palette'
    const STORAGE_COLLAPSED = 'dsh-usage-heatmap.collapsed'
    const PLATFORM_URL = 'https://platform.deepseek.com/usage'

    const STRINGS = {
      zh: {
        title: '用量热力图',
        metricToken: 'Token',
        metricCost: '金额',
        today: '今日',
        week: '近7天',
        month: '近30天',
        less: '少',
        more: '多',
        tokenOnly: '仅token',
        plan: '套餐',
        selfHosted: '自部署',
        unpriced: '未定价',
        estimate: '估算',
        noData: '本月无记录',
        back: '‹ 返回',
        requests: '次调用',
        noDay: '当日没有用量记录',
        loading: '正在聚合本地会话日志…',
        failed: '读取失败',
        retry: '重试',
        palette: '切换配色',
        prevMonth: '上个月',
        nextMonth: '下个月',
        prevDay: '前一天',
        nextDay: '后一天',
        refresh: '刷新',
        updated: '更新于',
        platform: '详细内容查询 DeepSeek 开放平台',
        other: '其他模型',
        collapse: '收起热力图',
        expand: '展开热力图',
        coupon: '代金券',
        couponUsedUp: '已用完',
        couponBalance: '余额',
        couponFace: '面值',
        couponUsed: '已用',
        couponExpiry: '到期',
        couponDays: '约可用 {n} 天',
        couponYears: '约可用 {n} 年',
        couponLessThanDay: '不足 1 天',
        couponCovered: '代金券可抵扣',
        couponAvg: '按近 {window} 天中有用量的 {days} 天估算：日均 {money}，合计 {total}',
        couponNoUsage: '近期没有可抵扣路由的用量',
        couponCapped: '可用天数受到期日限制',
        couponSheets: '共 {n} 张券',
        couponStale: '最近一次刷新失败',
        couponSource: '代金券数据来自 dsh-aliyun-coupon 插件',
      },
      en: {
        title: 'Usage heatmap',
        metricToken: 'Tokens',
        metricCost: 'Cost',
        today: 'Today',
        week: '7 days',
        month: '30 days',
        less: 'Less',
        more: 'More',
        tokenOnly: 'tokens only',
        plan: 'plan',
        selfHosted: 'self-hosted',
        unpriced: 'unpriced',
        estimate: 'estimate',
        noData: 'No records this month',
        back: '‹ Back',
        requests: 'calls',
        noDay: 'No usage on this day',
        loading: 'Aggregating local session logs…',
        failed: 'Read failed',
        retry: 'Retry',
        palette: 'Switch palette',
        prevMonth: 'Previous month',
        nextMonth: 'Next month',
        prevDay: 'Previous day',
        nextDay: 'Next day',
        refresh: 'Refresh',
        updated: 'Updated',
        platform: 'See DeepSeek Platform for full details',
        other: 'Other models',
        collapse: 'Collapse heatmap',
        expand: 'Expand heatmap',
        coupon: 'Voucher',
        couponUsedUp: 'used up',
        couponBalance: 'Balance',
        couponFace: 'Face value',
        couponUsed: 'Used',
        couponExpiry: 'Expires',
        couponDays: '~{n} days left',
        couponYears: '~{n} years left',
        couponLessThanDay: '<1 day left',
        couponCovered: 'voucher covers',
        couponAvg: 'estimated at {money}/day over {days} day(s) with usage in the last {window} (total {total})',
        couponNoUsage: 'no covered-route usage recently',
        couponCapped: 'limited by the expiry date',
        couponSheets: '{n} coupons',
        couponStale: 'last refresh failed',
        couponSource: 'voucher data from the dsh-aliyun-coupon plugin',
      },
    }

    /** Data colors are artwork: fixed per palette, independent of the theme. */
    const PALETTES = [
      { id: 'green', colors: ['rgba(22,163,74,0.16)', 'rgba(22,163,74,0.36)', 'rgba(22,163,74,0.58)', 'rgba(22,163,74,0.80)', '#15803d'] },
      { id: 'blue', colors: ['rgba(37,99,235,0.16)', 'rgba(37,99,235,0.36)', 'rgba(37,99,235,0.58)', 'rgba(37,99,235,0.80)', '#1d4ed8'] },
      { id: 'violet', colors: ['rgba(139,92,246,0.16)', 'rgba(139,92,246,0.36)', 'rgba(139,92,246,0.58)', 'rgba(139,92,246,0.82)', '#6d28d9'] },
      { id: 'amber', colors: ['rgba(245,158,11,0.18)', 'rgba(245,158,11,0.40)', 'rgba(245,158,11,0.62)', 'rgba(245,158,11,0.85)', '#b45309'] },
    ]

    const readLang = (locale) => {
      try {
        const active = locale?.getLocale?.()?.active
        if (typeof active === 'string' && active !== '') return active.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        /* a missing locale service falls back to the browser preference */
      }
      return typeof navigator !== 'undefined' && /^zh/i.test(navigator.language ?? '') ? 'zh' : 'en'
    }

    const pad2 = (value) => String(value).padStart(2, '0')
    const CURRENCY_SYMBOL = { CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: 'JP¥', HKD: 'HK$' }
    /** Formats a number defensively: a missing or non-finite value never reaches toFixed. */
    const amount = (value) => {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) return '0.00'
      return n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toFixed(3)
    }
    /**
     * Right-hand amount for one model. Accepts the current `{ currency, amount }`
     * shape and the older bare-number shape served by a not-yet-restarted host.
     */
    const moneyOf = (cost) => {
      if (cost === null || cost === undefined) return ''
      if (typeof cost === 'number') return Number.isFinite(cost) ? '¥' + amount(cost) : ''
      const value = Number(cost.amount)
      if (!Number.isFinite(value) || value <= 0) return ''
      return (CURRENCY_SYMBOL[cost.currency] ?? (cost.currency ?? '') + ' ') + amount(value)
    }
    const costsText = (costs) =>
      Object.entries(costs ?? {})
        .filter(([, value]) => Number.isFinite(value) && value > 0)
        .map(([currency, value]) => (CURRENCY_SYMBOL[currency] ?? currency + ' ') + amount(value))
        .join(' · ')
    const cellLabel = (date, day, onlyLabel) => {
      const parts = [date, tokens(day?.tokens ?? 0)]
      const money = costsText(day?.costs)
      if (money !== '') parts.push(money)
      if ((day?.tokenOnlyTokens ?? 0) > 0 && (day?.tokens ?? 0) > 0) {
        parts.push(onlyLabel + ' ' + Math.round((day.tokenOnlyTokens / day.tokens) * 100) + '%')
      }
      return parts.join(' · ')
    }
    const tokens = (value) => {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return '0'
      if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
      if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
      if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
      return String(Math.round(n))
    }

    /** Fill `{name}` placeholders in a string template. */
    const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''))

    /** Two-decimal wallet amount (a voucher balance is read at face precision). */
    const money2 = (currency, value) => {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) return ''
      return (CURRENCY_SYMBOL[currency] ?? (currency ?? '') + ' ') + n.toFixed(2)
    }

    const shortDay = (ms, lang) => {
      try {
        return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-CA', {
          timeZone: 'Asia/Shanghai',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(ms))
      } catch {
        return new Date(ms).toISOString().slice(0, 10)
      }
    }

    /** A finite number, or NaN for null, undefined, empty strings and booleans. */
    const numeric = (value) => {
      if (typeof value === 'number') return value
      if (typeof value === 'string' && value.trim() !== '') return Number(value)
      return Number.NaN
    }

    /**
     * Read the sibling `dsh-aliyun-coupon` snapshot. Answers null unless the route
     * returned a usable coupon object, so a missing, unconfigured or malformed
     * plugin payload shows nothing.
     */
    const couponSummary = (payload) => {
      const coupon = payload?.coupon
      if (coupon === null || coupon === undefined || typeof coupon !== 'object') return null
      const currency = typeof coupon.currency === 'string' && coupon.currency !== '' ? coupon.currency : 'CNY'
      const remaining = numeric(coupon.remaining)
      if (!Number.isFinite(remaining)) return null
      const nominal = numeric(coupon.nominal)
      const used = numeric(coupon.used)
      const expiry = Date.parse(String(coupon.expiry ?? ''))
      const count = numeric(coupon.count)
      const at = numeric(payload?.at)
      return {
        currency,
        remaining: Math.max(0, remaining),
        nominal: Number.isFinite(nominal) && nominal > 0 ? nominal : null,
        used: Number.isFinite(used) && used >= 0 ? used : null,
        count: Number.isFinite(count) && count > 0 ? Math.round(count) : 0,
        expiry: Number.isFinite(expiry) ? expiry : null,
        at: Number.isFinite(at) && at > 0 ? at : null,
        error: typeof payload?.error === 'string' ? payload.error : '',
      }
    }

    /** Estimated money one day spent on the routes a voucher can pay for. */
    const dayCoveredAmount = (day, providers, currency) => {
      const covered = providers instanceof Set ? providers : new Set(providers ?? [])
      let total = 0
      for (const model of day?.models ?? []) {
        if (!covered.has(model.provider)) continue
        const cost = model.cost
        if (cost === null || cost === undefined || typeof cost !== 'object') continue
        if (cost.currency !== currency) continue
        const amount = Number(cost.amount)
        if (Number.isFinite(amount) && amount > 0) total += amount
      }
      return total
    }

    /**
     * Days a voucher lasts at the recent pace: covered spend in the window divided
     * by the number of days that actually had covered spend, capped by expiry.
     * Returns null when there is nothing to extrapolate from.
     */
    const couponCoverage = ({ days, providers, currency, remaining, expiry, windowDays, from, to, now = Date.now() }) => {
      const covered = new Set(providers ?? [])
      if (covered.size === 0 || !(remaining > 0)) return null
      const hasExpiry = typeof expiry === 'number' && Number.isFinite(expiry)
      if (hasExpiry && expiry <= now) return null
      let total = 0
      let active = 0
      for (const day of days ?? []) {
        if (typeof day?.date !== 'string' || day.date < from || day.date > to) continue
        const amount = dayCoveredAmount(day, covered, currency)
        if (amount > 0) {
          total += amount
          active += 1
        }
      }
      if (!(total > 0) || active === 0) return null
      const dailyAverage = total / active
      let daysLeft = Math.floor(remaining / dailyAverage)
      let cappedByExpiry = false
      if (hasExpiry) {
        const toExpiry = Math.max(0, Math.floor((expiry - now) / 86400000))
        if (daysLeft > toExpiry) {
          daysLeft = toExpiry
          cappedByExpiry = true
        }
      }
      return { total, active, dailyAverage, daysLeft, cappedByExpiry, windowDays }
    }

    /** Short label for the summary row, e.g. "约可用 189 天". */
    const coverageLabel = (coverage, t) => {
      if (coverage === null || coverage === undefined) return ''
      if (!(coverage.daysLeft > 0)) return t.couponLessThanDay
      if (coverage.daysLeft >= 1000) return fill(t.couponYears, { n: (coverage.daysLeft / 365).toFixed(1) })
      return fill(t.couponDays, { n: coverage.daysLeft })
    }

    /** Hover text: balance, face value, expiry and how the estimate was made. */
    const couponTitle = (summary, coverage, t, lang) => {
      if (summary === null) return ''
      const money = (value) => money2(summary.currency, value)
      const parts = [t.couponBalance + ' ' + money(summary.remaining)]
      if (summary.nominal !== null) parts.push(t.couponFace + ' ' + money(summary.nominal))
      if (summary.used !== null) parts.push(t.couponUsed + ' ' + money(summary.used))
      if (summary.expiry !== null) parts.push(t.couponExpiry + ' ' + shortDay(summary.expiry, lang))
      const lines = [parts.join(' · ')]
      if (coverage !== null && coverage !== undefined) {
        lines.push(
          fill(t.couponAvg, {
            window: coverage.windowDays,
            days: coverage.active,
            money: money(coverage.dailyAverage),
            total: money(coverage.total),
          }),
        )
        if (coverage.cappedByExpiry) lines.push(t.couponCapped)
      } else if (summary.remaining > 0) {
        lines.push(t.couponNoUsage)
      }
      if (summary.count > 1) lines.push(fill(t.couponSheets, { n: summary.count }))
      if (summary.error !== '') lines.push(t.couponStale + ': ' + summary.error)
      const stamp =
        summary.at === null
          ? ''
          : ' · ' +
            t.updated +
            ' ' +
            new Date(summary.at).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US', {
              hour: '2-digit',
              minute: '2-digit',
            })
      lines.push(t.couponSource + stamp)
      return lines.join('\n')
    }

    const todayKey = () => {
      try {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
      } catch {
        return new Date().toISOString().slice(0, 10)
      }
    }
    const shiftDate = (date, delta) => {
      const next = new Date(date + 'T00:00:00Z')
      next.setUTCDate(next.getUTCDate() + delta)
      return next.toISOString().slice(0, 10)
    }
    const readStored = (key, fallback) => {
      try {
        const value = window.localStorage.getItem(key)
        return value === null || value === '' ? fallback : value
      } catch {
        return fallback
      }
    }
    const writeStored = (key, value) => {
      try {
        window.localStorage.setItem(key, value)
      } catch {
        /* private mode: keep the in-memory choice */
      }
    }

    const STYLE = `
      [data-dsh-uhm] { box-sizing: border-box; flex: 1 1 100%; width: 100%; margin: 2px 0 4px; padding: 2px 8px 6px; display: flex; flex-direction: column; gap: 3px; color: var(--dsw-alias-label-primary); font: inherit; }
      [data-dsh-uhm] * { box-sizing: border-box; }
      .uhm-head { display: flex; align-items: center; gap: 2px; min-height: 18px; }
      .uhm-title { font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-secondary); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; background: transparent; border: none; padding: 0; text-align: left; font-family: inherit; }
      .uhm-title:hover { color: var(--dsw-alias-label-primary); }
      .uhm-icon { width: 18px; height: 18px; padding: 0; border: none; border-radius: 4px; background: transparent; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; color: var(--dsw-alias-label-secondary); flex: none; }
      .uhm-icon:hover { background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.12)); color: var(--dsw-alias-label-primary); }
      .uhm-bar { display: flex; align-items: center; gap: 2px; }
      .uhm-month { font-size: 12.5px; font-weight: 600; padding: 0 2px; border-radius: 4px; cursor: pointer; }
      .uhm-month:hover { color: var(--dsw-alias-label-primary); }
      .uhm-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); justify-items: center; gap: 2px; margin-top: 0; }
      .uhm-wd { font-size: 9.5px; line-height: 12px; text-align: center; color: var(--dsw-alias-label-secondary); opacity: 0.75; }
      .uhm-cell { position: relative; aspect-ratio: 1 / 1; width: 100%; max-width: 28px; padding: 0; border: 1px solid transparent; border-radius: 3px; background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.1)); cursor: pointer; display: flex; align-items: flex-start; justify-content: flex-start; }
      .uhm-cell span { font-size: 9.5px; line-height: 1; padding: 2px 0 0 3px; font-variant-numeric: tabular-nums; pointer-events: none; }
      .uhm-cell[data-empty='true'] { background: transparent; cursor: default; border-color: transparent; }
      .uhm-cell[data-today='true'] { border-color: var(--dsw-alias-label-secondary, rgba(255,255,255,0.6)); }
      .uhm-cell:hover { outline: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.5)); outline-offset: 1px; }
      .uhm-legend { display: flex; align-items: center; justify-content: flex-end; gap: 2px; font-size: 9px; line-height: 10px; color: var(--dsw-alias-label-secondary); }
      .uhm-week { margin-top: 2px; }
      .uhm-week-cell { max-width: 26px; }
      .uhm-legend i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
      .uhm-sum { display: flex; flex-wrap: wrap; gap: 2px 8px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .uhm-sum b { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .uhm-coupon { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 4px; font-size: 11px; line-height: 14px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; cursor: default; }
      .uhm-coupon b { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .uhm-detail { display: flex; flex-direction: column; gap: 4px; }
      .uhm-dhead { display: flex; align-items: center; gap: 6px; }
      .uhm-back { padding: 0; border: none; background: transparent; color: var(--dsw-alias-label-primary); font-size: 11.5px; cursor: pointer; font-family: inherit; }
      .uhm-date { font-size: 12.5px; font-weight: 600; }
      .uhm-dtot { font-size: 11.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
      .uhm-rows { display: flex; flex-direction: column; gap: 2px; }
      .uhm-row { display: flex; align-items: baseline; gap: 6px; font-size: 11.5px; font-variant-numeric: tabular-nums; }
      .uhm-row .n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
      .uhm-row .t { color: var(--dsw-alias-label-secondary); }
      .uhm-row .c { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .uhm-state { font-size: 11px; color: var(--dsw-alias-label-secondary); padding: 4px 0; text-align: center; }
      .uhm-state[data-error='true'] { color: var(--dsw-alias-state-error-primary, #ef4444); }
      .uhm-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 9.5px; line-height: 12px; color: var(--dsw-alias-label-secondary); }
      .uhm-link { color: var(--dsw-alias-label-secondary); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .uhm-link:hover { color: var(--dsw-alias-label-primary); text-decoration: underline; }
      .uhm-refresh { padding: 0; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 9.5px; cursor: pointer; font-family: inherit; white-space: nowrap; }
      .uhm-refresh:hover { color: var(--dsw-alias-label-primary); }
      div:has(> [data-slot="${SLOT}"]):has([data-dsh-uhm]) { flex-wrap: wrap; align-items: stretch; row-gap: 0; }
      [data-slot="${SLOT}"]:has([data-dsh-uhm]) { flex: 1 1 100%; min-width: 0; }
      [data-slot="${SLOT}"]:has([data-dsh-uhm]) + [data-slot="${SLOT}"] { padding-top: 2px; }
    `

    const Style = () => h('style', { 'data-dsh-uhm-style': '' }, STYLE)

    /** Calendar cells for one month, Monday first, padded to whole weeks. */
    const monthCells = (year, monthIndex) => {
      const first = new Date(Date.UTC(year, monthIndex, 1))
      const offset = (first.getUTCDay() + 6) % 7
      const count = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
      const cells = []
      for (let i = 0; i < offset; i += 1) cells.push(null)
      for (let day = 1; day <= count; day += 1) cells.push(`${year}-${pad2(monthIndex + 1)}-${pad2(day)}`)
      while (cells.length % 7 !== 0) cells.push(null)
      return cells
    }

    const navStyle = {
      width: 16,
      height: 16,
      padding: 0,
      border: 'none',
      borderRadius: 3,
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary)',
      cursor: 'pointer',
      lineHeight: '1',
      fontSize: 12,
      fontFamily: 'inherit',
      flex: 'none',
    }

    function HeatmapCard({ locale, wide }) {
      const [lang, setLang] = useState(() => readLang(locale))
      const [collapsed, setCollapsed] = useState(() => readStored(STORAGE_COLLAPSED, '0') === '1')
      const [paletteIndex, setPaletteIndex] = useState(() => {
        const stored = Number(readStored(STORAGE_PALETTE, '0'))
        return Number.isFinite(stored) && stored >= 0 && stored < PALETTES.length ? stored : 0
      })
      const [state, setState] = useState({ status: 'loading', data: null, error: null })
      const [coupon, setCoupon] = useState({ status: 'off', data: null })
      const [selected, setSelected] = useState(null)
      const [fromCollapsed, setFromCollapsed] = useState(false)
      const [cursor, setCursor] = useState(null)
      /** Only the newest poll may publish; a slow earlier reply is dropped. */
      const loadTicket = useRef(0)

      useEffect(() => {
        if (locale === undefined || locale === null || typeof locale.subscribe !== 'function') return undefined
        const unsubscribe = locale.subscribe(() => setLang(readLang(locale)))
        return typeof unsubscribe === 'function' ? unsubscribe : undefined
      }, [locale])

      /**
       * Ask the sibling `dsh-aliyun-coupon` plugin for its cached snapshot. It is a
       * same-origin GET on the local host; any failure leaves the row hidden rather
       * than reporting an error for a plugin the user may not have installed.
       */
      const loadCoupon = useCallback(async (data, ticket) => {
        const integration = data?.integrations?.aliyunCoupon
        if (
          integration === undefined ||
          integration === null ||
          integration.enabled !== true ||
          typeof integration.route !== 'string'
        ) {
          if (ticket === loadTicket.current) setCoupon({ status: 'off', data: null })
          return
        }
        try {
          const response = await fetch(integration.route, { headers: { accept: 'application/json' } })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const payload = await response.json()
          if (ticket !== loadTicket.current) return
          setCoupon({ status: 'ready', data: payload })
        } catch {
          if (ticket === loadTicket.current) setCoupon({ status: 'off', data: null })
        }
      }, [])

      const load = useCallback(async () => {
        const ticket = (loadTicket.current += 1)
        try {
          const response = await fetch('/api/usage-heatmap', { headers: { accept: 'application/json' } })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const data = await response.json()
          if (!data || data.ok !== true) throw new Error(data?.error ?? 'invalid payload')
          if (ticket !== loadTicket.current) return
          setState({ status: 'ready', data, error: null })
          await loadCoupon(data, ticket)
        } catch (error) {
          // A slow earlier poll must not overwrite a newer successful one.
          if (ticket !== loadTicket.current) return
          setState((current) => ({
            status: current.data === null ? 'error' : 'stale',
            data: current.data,
            error: error instanceof Error ? error.message : String(error),
          }))
        }
      }, [loadCoupon])

      useEffect(() => {
        if (wide === false) return undefined
        void load()
        const timer = window.setInterval(() => void load(), 60000)
        const onWake = () => {
          if (document.visibilityState !== 'hidden') void load()
        }
        document.addEventListener('visibilitychange', onWake)
        window.addEventListener('focus', onWake)
        return () => {
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onWake)
          window.removeEventListener('focus', onWake)
        }
      }, [load, wide])

      const t = STRINGS[lang] ?? STRINGS.en
      const data = state.data
      const dayMap = useMemo(() => {
        const map = new Map()
        for (const day of data?.days ?? []) map.set(day.date, day)
        return map
      }, [data])

      const month = useMemo(() => {
        if (cursor !== null) return cursor
        const today = todayKey()
        return { year: Number(today.slice(0, 4)), monthIndex: Number(today.slice(5, 7)) - 1 }
      }, [cursor])

      const valueOf = useCallback((day) => (day === undefined ? 0 : day.tokens), [])

      const cells = useMemo(() => monthCells(month.year, month.monthIndex), [month])
      const max = Math.max(0, ...cells.filter(Boolean).map((date) => valueOf(dayMap.get(date))))
      const level = (value) => {
        if (value <= 0 || max <= 0) return 0
        if (value >= max * 0.75) return 4
        if (value >= max * 0.5) return 3
        if (value >= max * 0.25) return 2
        return 1
      }

      const palette = PALETTES[paletteIndex]

      /** Tokens per provider within the viewed month, used for plan-quota percentages. */
      const monthProviderTokens = useMemo(() => {
        const map = new Map()
        const prefix = `${month.year}-${pad2(month.monthIndex + 1)}`
        for (const day of data?.days ?? []) {
          if (!day.date.startsWith(prefix)) continue
          for (const model of day.models) map.set(model.provider, (map.get(model.provider) ?? 0) + model.tokens)
        }
        return map
      }, [data, month])

      /** Right-hand detail text: an amount when priced, otherwise the reason it is missing. */
      const badgeFor = (model) => {
        if (model === undefined) return ''
        if (typeof model.cost === 'number') return ''
        if (model.kind === 'subscription') {
          const quota = data?.plans?.[model.provider]?.quotaTokensPerMonth
          if (quota) {
            const used = monthProviderTokens.get(model.provider) ?? 0
            return t.plan + ' ' + Math.round((used / quota) * 100) + '%'
          }
          return t.plan
        }
        if (model.kind === 'self-hosted') return t.selfHosted
        if (model.quality === 'none' || model.cost === null) return t.unpriced
        if (model.quality === 'reference') return t.estimate
        return ''
      }
      const today = todayKey()
      /** Tokens, per-currency money and token-only volume over a closed date range. */
      const sumSince = (from) => {
        const total = { tokens: 0, tokenOnly: 0, costs: {} }
        for (const day of data?.days ?? []) {
          if (day.date < from || day.date > today) continue
          total.tokens += day.tokens
          total.tokenOnly += day.tokenOnlyTokens ?? 0
          for (const [currency, value] of Object.entries(day.costs ?? {})) {
            total.costs[currency] = (total.costs[currency] ?? 0) + value
          }
        }
        return total
      }
      const rangeLabel = (total) => {
        const parts = [tokens(total.tokens)]
        const money = costsText(total.costs)
        if (money !== '') parts.push(money)
        if (total.tokenOnly > 0 && total.tokens > 0) {
          parts.push(t.tokenOnly + ' ' + Math.round((total.tokenOnly / total.tokens) * 100) + '%')
        }
        return parts.join(' · ')
      }

      // Coupon collaboration: the host half decides which routes a voucher can pay
      // for; the browser half reads the snapshot and does the arithmetic locally.
      const couponSummaryValue = coupon.status === 'ready' ? couponSummary(coupon.data) : null
      const couponIntegration = data?.integrations?.aliyunCoupon
      const couponProviders = Array.isArray(couponIntegration?.providers) ? couponIntegration.providers : []
      const windowRaw = Number(couponIntegration?.windowDays)
      const couponWindow = Number.isFinite(windowRaw) && windowRaw > 0 ? Math.round(windowRaw) : 7
      const couponCoverageValue =
        couponSummaryValue === null
          ? null
          : couponCoverage({
              days: data?.days ?? [],
              providers: couponProviders,
              currency: couponSummaryValue.currency,
              remaining: couponSummaryValue.remaining,
              expiry: couponSummaryValue.expiry,
              windowDays: couponWindow,
              from: shiftDate(today, -(couponWindow - 1)),
              to: today,
            })
      const couponRemaining = couponSummaryValue !== null && couponSummaryValue.remaining > 0
      const couponRow =
        couponSummaryValue === null
          ? null
          : h(
              'div',
              {
                className: 'uhm-coupon',
                title: couponTitle(couponSummaryValue, couponCoverageValue, t, lang),
              },
              h('span', null, t.coupon + ' '),
              h('b', null, money2(couponSummaryValue.currency, couponSummaryValue.remaining)),
              couponRemaining ? null : h('span', null, ' · ' + t.couponUsedUp),
              couponRemaining && couponCoverageValue !== null
                ? h('span', null, ' · ' + coverageLabel(couponCoverageValue, t))
                : null,
            )
      const shiftMonth = (delta) => {
        const date = new Date(Date.UTC(month.year, month.monthIndex + delta, 1))
        setCursor({ year: date.getUTCFullYear(), monthIndex: date.getUTCMonth() })
      }
      const toggleCollapsed = () => {
        const next = !collapsed
        setFromCollapsed(false)
        // Collapsing always leaves the day detail behind, so re-expanding shows the month grid.
        if (next) setSelected(null)
        setCollapsed(next)
        writeStored(STORAGE_COLLAPSED, next ? '1' : '0')
      }
      /** Leaving a day detail that was opened from the collapsed strip returns to it. */
      const closeDetail = () => {
        setSelected(null)
        if (fromCollapsed) {
          setFromCollapsed(false)
          setCollapsed(true)
          writeStored(STORAGE_COLLAPSED, '1')
        }
      }

      if (wide === false) return null

      const header = h(
        'div',
        { className: 'uhm-head' },
        h(
          'button',
          { type: 'button', className: 'uhm-title', title: collapsed ? t.expand : t.collapse, onClick: toggleCollapsed },
          (collapsed ? '▸ ' : '▾ ') + t.title,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'uhm-icon',
            title: t.palette,
            'aria-label': t.palette,
            onClick: () => {
              const next = (paletteIndex + 1) % PALETTES.length
              setPaletteIndex(next)
              writeStored(STORAGE_PALETTE, String(next))
            },
          },
          h('span', {
            style: { width: 10, height: 10, borderRadius: 3, display: 'inline-block', background: palette.colors[4] },
          }),
        ),
      )

      const summary = h(
        'div',
        { className: 'uhm-sum' },
        h('span', null, t.today + ' ', h('b', null, rangeLabel(sumSince(today)))),
        h('span', null, t.week + ' ', h('b', null, rangeLabel(sumSince(shiftDate(today, -6))))),
        h('span', null, t.month + ' ', h('b', null, rangeLabel(sumSince(shiftDate(today, -29))))),
      )

      if (collapsed) {
        const weekdayOffset = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
        const weekDates = Array.from({ length: 7 }, (_, index) => shiftDate(today, index - weekdayOffset))
        const weekMax = Math.max(0, ...weekDates.map((date) => valueOf(dayMap.get(date))))
        const weekWeekdays = lang === 'zh' ? ['一', '二', '三', '四', '五', '六', '日'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S']
        const strip = weekWeekdays.map((label, index) => h('span', { key: 'wd' + index, className: 'uhm-wd' }, label))
        weekDates.forEach((date) => {
          const day = dayMap.get(date)
          const value = valueOf(day)
          const weekLevel = value <= 0 || weekMax <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((value / weekMax) * 4)))
          const future = date > today
          strip.push(
            h(
              'button',
              {
                key: date,
                type: 'button',
                className: 'uhm-cell uhm-week-cell',
                'data-today': date === today ? 'true' : 'false',
                title: cellLabel(date, day, t.tokenOnly),
                disabled: future,
                'aria-label': date + ' ' + tokens(value),
                style: {
                  background: value <= 0 ? undefined : palette.colors[weekLevel - 1],
                  color: weekLevel >= 2 ? 'rgba(255,255,255,0.92)' : 'var(--dsw-alias-label-secondary)',
                  opacity: future ? 0.4 : 1,
                  cursor: future ? 'default' : 'pointer',
                },
                onClick: () => {
                  if (future) return
                  setFromCollapsed(true)
                  setCollapsed(false)
                  writeStored(STORAGE_COLLAPSED, '0')
                  setSelected(date)
                },
              },
              h('span', null, String(Number(date.slice(8, 10)))),
            ),
          )
        })
        const legend = h(
          'div',
          { className: 'uhm-legend' },
          h('span', null, t.less),
          ...palette.colors.map((color, index) => h('i', { key: 'l' + index, style: { background: color } })),
          h('span', null, t.more),
        )
        return h(
          'div',
          { 'data-dsh-uhm': '' },
          h(Style),
          header,
          h('div', { className: 'uhm-grid uhm-week' }, strip),
          legend,
          summary,
          couponRow,
        )
      }

      const toolbar = h(
        'div',
        { className: 'uhm-bar' },
        h(
          'button',
          { type: 'button', style: navStyle, title: t.prevMonth, 'aria-label': t.prevMonth, onClick: () => shiftMonth(-1) },
          '‹',
        ),
        h(
          'span',
          {
            className: 'uhm-month',
            role: 'button',
            tabIndex: 0,
            title: t.today,
            onClick: () => setCursor(null),
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') setCursor(null)
            },
          },
          lang === 'zh' ? `${month.year}年${month.monthIndex + 1}月` : `${month.year}-${pad2(month.monthIndex + 1)}`,
        ),
        h(
          'button',
          { type: 'button', style: navStyle, title: t.nextMonth, 'aria-label': t.nextMonth, onClick: () => shiftMonth(1) },
          '›',
        ),
      )

      let body
      if (state.status === 'loading') {
        body = h('div', { className: 'uhm-state' }, t.loading)
      } else if (state.status === 'error') {
        body = h(
          'div',
          { className: 'uhm-state', 'data-error': 'true' },
          h('div', null, t.failed + ': ' + state.error),
          h('button', { type: 'button', className: 'uhm-refresh', onClick: () => void load() }, t.retry),
        )
      } else if (selected !== null) {
        const day = dayMap.get(selected)
        const rows = []
        if (day !== undefined) {
          for (const model of day.models.slice(0, 7)) {
            rows.push(
              h(
                'div',
                { className: 'uhm-row', key: model.provider + '\u0000' + model.model },
                h('span', { className: 'n', title: model.model }, model.model),
                h('span', { className: 't' }, tokens(model.tokens)),
                h('span', { className: 'c' }, model.cost === null ? badgeFor(model) : moneyOf(model.cost)),
              ),
            )
          }
          if (day.models.length > 7) {
            const rest = day.models.slice(7)
            rows.push(
              h(
                'div',
                { className: 'uhm-row', key: '__other' },
                h('span', { className: 'n' }, t.other + ' ×' + rest.length),
                h('span', { className: 't' }, tokens(rest.reduce((sum, model) => sum + model.tokens, 0))),
                h('span', { className: 'c' }, (() => {
                  const restCosts = {}
                  for (const model of rest) {
                    if (model.cost === null) continue
                    restCosts[model.cost.currency] = (restCosts[model.cost.currency] ?? 0) + model.cost.amount
                  }
                  const text = costsText(restCosts)
                  return text !== '' ? text : badgeFor(rest[0])
                })()),
              ),
            )
          }
        }
        const shiftSelected = (delta) => {
          const next = shiftDate(selected, delta)
          setSelected(next)
          setCursor({ year: Number(next.slice(0, 4)), monthIndex: Number(next.slice(5, 7)) - 1 })
        }
        // Never claim more coverage than the voucher still holds or than it has
        // until expiry; an expired snapshot covers nothing.
        const couponUsable =
          couponSummaryValue !== null &&
          couponRemaining &&
          (couponSummaryValue.expiry === null || couponSummaryValue.expiry > Date.now())
        const coveredCost = !couponUsable
          ? 0
          : Math.min(
              dayCoveredAmount(day, couponProviders, couponSummaryValue.currency),
              couponSummaryValue.remaining,
            )
        body = h(
          'div',
          { className: 'uhm-detail' },
          h(
            'div',
            { className: 'uhm-dhead' },
            h('button', { type: 'button', className: 'uhm-back', onClick: closeDetail }, t.back),
          ),
          h(
            'div',
            { className: 'uhm-dhead' },
            h(
              'button',
              { type: 'button', style: navStyle, title: t.prevDay, 'aria-label': t.prevDay, onClick: () => shiftSelected(-1) },
              '‹',
            ),
            h('span', { className: 'uhm-date' }, selected),
            h(
              'button',
              { type: 'button', style: navStyle, title: t.nextDay, 'aria-label': t.nextDay, onClick: () => shiftSelected(1) },
              '›',
            ),
          ),
          day === undefined
            ? h('div', { className: 'uhm-state' }, t.noDay)
            : h(
                'div',
                { className: 'uhm-dtot' },
                tokens(day.tokens) +
                  ' tokens' +
                  (costsText(day.costs) !== '' ? ' · ' + costsText(day.costs) : '') +
                  ((day.tokenOnlyTokens ?? 0) > 0 && day.tokens > 0
                    ? ' · 仅token ' + Math.round((day.tokenOnlyTokens / day.tokens) * 100) + '%'
                    : '') +
                  ' · ' +
                  day.requests +
                  ' ' +
                  t.requests +
                  (coveredCost > 0
                    ? ' · ' +
                      t.couponCovered +
                      ' ' +
                      money2(couponSummaryValue.currency, coveredCost)
                    : ''),
              ),
          day === undefined ? null : h('div', { className: 'uhm-rows' }, rows),
        )
      } else {
        const grid = []
        const weekdays = lang === 'zh' ? ['一', '二', '三', '四', '五', '六', '日'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S']
        weekdays.forEach((label, index) => grid.push(h('span', { key: 'wd' + index, className: 'uhm-wd' }, label)))
        let hasAny = false
        cells.forEach((date, index) => {
          if (date === null) {
            grid.push(h('span', { key: 'e' + index, className: 'uhm-cell', 'data-empty': 'true' }))
            return
          }
          const day = dayMap.get(date)
          const value = valueOf(day)
          if (value > 0) hasAny = true
          const cellLevel = level(value)
          grid.push(
            h(
              'button',
              {
                key: date,
                type: 'button',
                className: 'uhm-cell',
                'data-today': date === today ? 'true' : 'false',
                style: {
                  background: value <= 0 ? undefined : palette.colors[cellLevel - 1],
                  color: cellLevel >= 2 ? 'rgba(255,255,255,0.92)' : 'var(--dsw-alias-label-secondary)',
                },
                title: cellLabel(date, day, t.tokenOnly) + (day === undefined ? '' : ' · ' + day.requests + ' ' + t.requests),
                disabled: date > today,
                'aria-label': date + ' ' + tokens(value),
                onClick: () => {
                  if (date > today) return
                  setSelected(date)
                },
              },
              h('span', null, String(Number(date.slice(8, 10)))),
            ),
          )
        })
        const legend = h(
          'div',
          { className: 'uhm-legend' },
          h('span', null, t.less),
          ...palette.colors.map((color, index) => h('i', { key: 'l' + index, style: { background: color } })),
          h('span', null, t.more),
        )
        body = h(
          'div',
          null,
          h('div', { className: 'uhm-grid' }, grid),
          hasAny ? null : h('div', { className: 'uhm-state' }, t.noData),
          legend,
        )
      }

      const updated = new Date(data?.generatedAt ?? Date.now()).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
      })

      const foot = h(
        'div',
        { className: 'uhm-foot' },
        h('a', { className: 'uhm-link', href: PLATFORM_URL, target: '_blank', rel: 'noreferrer noopener' }, t.platform),
        h(
          'button',
          { type: 'button', className: 'uhm-refresh', onClick: () => void load(), title: t.refresh },
          state.status === 'stale' ? t.failed : t.updated + ' ' + updated,
        ),
      )

      return h('div', { 'data-dsh-uhm': '' }, h(Style), header, selected === null ? toolbar : null, body, summary, couponRow, foot)
    }

    const plugin = {
      inject: ['slots'],
      apply(ctx) {
        const locale = ctx.get?.('locale')
        ctx.slots.inject(SLOT, () =>
          ctx.slots.register(
            { name: SLOT, id: ENTRY, order: 1, label: '用量热力图' },
            (props) => h(HeatmapCard, { ...props, locale }),
          ),
        )
      },
    }
    // Non-enumerable test seam: the pure voucher helpers are readable from a
    // Node test without taking part in the plugin object the slot runtime sees.
    Object.defineProperty(plugin, 'helpers', {
      value: { money2, couponSummary, dayCoveredAmount, couponCoverage, coverageLabel, couponTitle },
      enumerable: false,
    })
    return plugin
  },
})
