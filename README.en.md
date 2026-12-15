# dsh-usage-heatmap

A usage heatmap for the DeepSeek Harness sidebar. It aggregates tokens and estimated CNY spend per day, with per-model detail for a selected day.

Target: DSH 0.2.2-rc.3 and above, below 0.4.0 (includes 0.3.0-rc.1). Verified on 0.2.2-rc.3, 0.2.2-rc.5 and 0.3.0-rc.1, Windows Desktop.

## Comparison with similar plugins

- `dsh-heatmap-cost`: covers cost coloring, peak/off-peak pricing and multi-source aggregation; it scans `session.jsonl.zstd` and does not read `session.v4.jsonl.zstd` written by DSH 0.2.x; its peer ranges target 0.1.0-rc and fail the version check on 0.2.x.
- `Seren-715/dsh-token-heatmap`: full CNY price handling; colors by tokens, so cost requires opening a day.
- `dsh-usage-statistics-panel`: complete usage statistics without a money dimension.

This plugin targets the 0.2.x / 0.3.x session.v4 log format and contains no legacy branch.

## Features

**Persistent sidebar card, two states.** Expanded it shows a month calendar; collapsed it shows one summary line plus the current week. It is placed below the workspace list and above the plugin market, and is not rendered when the sidebar is collapsed to the 56px rail.

**The collapsed state shows the current week.** Monday to Sunday with weekday headers and day numbers, colored by tokens, today outlined. Dates are derived from the current day, so the week advances automatically. Clicking a day expands the card and opens that day's detail.

**Money is resolved per model source.** Each (route, model) pair is priced in this order: configured provider override → configured model price → the route's own price table → built-in price → unpriced. Peak hours belong to the route: DeepSeek routes use the official window (Beijing time Mon–Fri 09:00–12:00 and 14:00–18:00; weekends and 2026 Chinese public holidays use off-peak; days before 2026-09-29 use the flat price then in effect), while Alibaba routes (`qianwen`, `aliyun`, `bailian`, `dashscope`) use the Bailian window (22:00–08:00 Beijing time is off-peak, every other hour is peak; weekends and holidays are not exempt). Other vendors accumulate in their own billing currency; the panel does not convert currencies.

**Unpriced sources degrade instead of inventing an amount.**

| Case | Shown |
| --- | --- |
| Official or user-configured price | Tokens + amount |
| Built-in reference price (non-DeepSeek) | Tokens + amount, marked "estimate" |
| Subscription plan | Tokens, marked "plan" |
| Self-hosted | Tokens, marked "self-hosted" |
| Unknown model | Tokens, marked "unpriced" |

Comparison with the platform bill at one point in time: 915M tokens and ¥42.4 here, 910.7M and ¥43.1 on the platform, a 1–2% difference.

**Deduplication at the event level.** One call can be persisted both in the legacy log and its v4 copy, and fork/seed sessions copy the parent history into the child log. Records are identified by `(time, model, usage)`; 6,700 duplicates were identified among 8,400 records.

**History is stored separately.** Daily totals are written to `history.json` and remain queryable after session logs are cleaned or rotated. An archived day is kept at the larger token total, so a temporarily unreadable log cannot overwrite existing data.

**Per-day detail.** Total tokens, per-currency amounts, call count, and per-model tokens, amount and pricing state; `‹ date ›` steps by day and follows the month.

**Works with `dsh-aliyun-coupon`.** When that plugin is enabled in the same sidebar, the heatmap reads its same-origin cached snapshot and shows the Alibaba Cloud voucher balance below the summary, together with the days it would last at the recent Alibaba-route pace; the day detail marks the amount a voucher could cover. The row stays hidden when the plugin is absent, has no AccessKey configured, or cannot be reached; if its own last refresh failed, the last values stay visible with the failure noted in the tooltip. Either way nothing else is affected. See "Working with dsh-aliyun-coupon" below.

**No external network access.** It reads local logs, writes two cache files, and calls one same-origin local route when the voucher integration is on. API keys are not present in session logs and are not read by the plugin.

## Install

Requires DSH 0.2.2-rc.3 or above (below 0.4.0). Package name is `@local/dsh-usage-heatmap`; it is not published to npm. Install from the Git repository or from the archive attached to a Release.

From the repository (recommended; re-run to upgrade):

```sh
dsh plugin --profile desktop add https://github.com/Sakura-pig/dsh-usage-heatmap
```

Desktop, manual:

1. Download `dsh-usage-heatmap-0.3.0.zip` from [Releases](https://github.com/Sakura-pig/dsh-usage-heatmap/releases) and extract it, or use a git clone;
2. Sidebar **Plugins → Add plugin**, enter the absolute path of the directory;
3. Restart DSH (host code update), then refresh the page.

```sh
dsh plugin --profile desktop add "D:\path\to\dsh-usage-heatmap"
```

If the card does not appear, first check that the plugin entry is enabled and shows no error. Host code updates require a restart; refreshing the page alone does not load the new host module.

## Usage

- **Expand / collapse**: click the "Usage heatmap" title. Collapsed shows the title, the current week, the legend, and today / last 7 days / last 30 days.
- **Switch month**: `‹ 2026-11 ›`; click the month label to return to the current month.
- **Day detail**: click a day cell. `‹ Back` returns to the calendar; `‹ date ›` steps by day.
- **Palette**: the swatch on the right cycles four data palettes; the choice is stored in localStorage.
- **Platform bill**: the footer link opens the DeepSeek platform.
- **Refresh**: every 60 seconds, and when the page becomes visible or the window gains focus.

## Configuration

Add to `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (restart DSH after changing it):

```yaml
- id: usage-heatmap
  config:
    providers:
      # relay: apply the list price with a 1.2x markup, no peak split
      my-relay: { kind: relay, currency: CNY, scale: 1.2, peak: false }
      # local inference: tokens only
      local-vllm: { kind: self-hosted }
      # subscription plan: tokens only
      my-subscription: { kind: subscription }
    prices:
      'gpt-5*': { currency: USD, hit: 1.25, miss: 2.5, out: 10 }
      'claude-*': { currency: USD, hit: 0.3, miss: 3, out: 15 }
      'my-vendor-model': { currency: CNY, hit: 0.1, miss: 1, out: 2, provider: my-relay }
    coupon:
      enabled: true            # false disables the voucher integration
      route: /api/dsh-aliyun-coupon/overview
      windowDays: 7            # averaging window for the daily pace, 1-90
      providers: [qianwen]     # routes a voucher may cover; defaults to the Alibaba routes
```

`prices` keys accept `prefix*`, `*suffix`, `*contains*` and exact names; values are cache-hit / cache-miss / output prices per 1M tokens. An optional `provider` limits an entry to one route. `providers` keys are the route names found in session logs (`deepseek-official`, `deepseek-account`, or custom pi-ai routes).

## Working with dsh-aliyun-coupon

[dsh-aliyun-coupon](https://github.com/fvvef121-cell/dsh-aliyun-coupon) queries Alibaba Cloud coupon balances with a read-only RAM AccessKey and renders a balance card in the same sidebar footer. The heatmap **never contacts Alibaba and never reads its AccessKey**: the browser fetches the sibling plugin's cached snapshot from its same-origin read-only route `GET /api/dsh-aliyun-coupon/overview`, which accepts loopback requests only and rejects forwarded requests.

On success the panel adds a row below the summary:

```
代金券 ¥297.60 · 约可用 116 天
```

Hovering shows the balance, face value, used amount, expiry date, how the estimate was derived, and the source plugin with its refresh time. The remaining days are based on the average spend of days with covered usage inside the last `windowDays` days, capped by the expiry date; when no covered route has usage it shows the balance alone. In the day detail, a day with covered spend appends `代金券可抵扣 ¥x.xx`, which is the smallest of that day's covered-route estimate, the current balance and the days left before expiry.

Alibaba routes (`qianwen`, `aliyun`, `bailian`, `dashscope`) count as covered by default, matching the pricing profile; override with `coupon.providers`. The row is a reference only — the actual deduction is on the Alibaba Cloud bill. It stays hidden when `dsh-aliyun-coupon` is absent, has no AccessKey configured, or cannot be reached (including when the Web GUI is opened through a reverse proxy or tunnel); when that plugin's own last refresh failed, its cached values remain visible with the failure noted in the tooltip.

To turn the integration off, configure `coupon: { enabled: false }`.

## Cost model

### DeepSeek official (built in, CNY)

| Model | Cache hit (off/peak) | Cache miss (off/peak) | Output (off/peak) |
| --- | --- | --- | --- |
| `deepseek-flash`, `deepseek-v4.1-flash` | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
| `deepseek-v4-pro` | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 |

CNY per 1M tokens. Cache writes are charged at the miss price.

### Alibaba (Bailian / Qianwen platform, per route)

When the route name matches `qianwen`, `aliyun`, `bailian` or `dashscope`, rates come from the Alibaba Bailian "China North 2 (Beijing)" list price (collected 2026-12-16):

| Model | Cache hit (off/peak) | Cache miss (off/peak) | Output (off/peak) |
| --- | --- | --- | --- |
| `deepseek-v4.1-flash` (including the `-1017` and `-1214` snapshots) | 0.02 / 0.04 | 1 / 2 | 4 / 8 |

CNY per 1M tokens. **Off-peak is 22:00–08:00 UTC+8; every other hour is peak, and weekends and public holidays are not exempt.** On 2026-12-22 the undated `deepseek-v4.1-flash` alias moves from snapshot `-1017` to `-1214` at the same price. Source: <https://docs.bailian.console.aliyun.com/zh/model-studio/deepseek-v4-1-flash.md>.

DeepSeek and Bailian list the same rates for `deepseek-v4.1-flash`; only the time-of-day split differs, so each route is bucketed by its own rule. Models not listed in the Bailian table (such as `deepseek-v4-pro` or `qwen4-max`) keep their global price row on this route and are marked as an estimate, because the two vendors' rates are not verified to match.

### Other sources

Built-in reference prices (collected 2026-12-07, all shown as estimates):

| Vendor | Models | Currency |
| --- | --- | --- |
| OpenAI | `gpt-6.2-astra`, `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`, `gpt-5.6-sol/terra/luna` | USD |
| Anthropic | `claude-fable-5.2`, `claude-opus-5.5`, `claude-sonnet-5.5`, `claude-haiku-5.5`, plus `claude-opus-5`, `claude-sonnet-5`, `claude-haiku-4.5` | USD |
| Zhipu | `glm-5.4/5.3/5.2`, `glm-5.3-flash(x)`, `glm-5.1`, `glm-4.7`, `glm-4.6v` | CNY |
| Alibaba | `qwen4-max`, `qwen3.8-max`, `qwen3.7-plus`, `qwen3.8-flash` | CNY |
| Moonshot | `kimi-k3.1-pro(-highspeed)`, `kimi-k3` | CNY |
| ByteDance | `doubao-seed-2.1-pro/lite`, `doubao-seed-2.0-pro/mini` | CNY |
| MiniMax | `minimax-m4`, `minimax-m3.1-flash`, `minimax-m3` | CNY |
| Baidu | `ernie-5.5-flash` | CNY |

Unknown models count tokens only. Gemini pricing could not be read from its official pages at collection time, so it is not built in; configure it through `prices`.

Known accounting differences:

- OpenAI and Anthropic cache writes are priced with their own rules (a separate write price; the miss price when unset);
- Models with long-context tiers use the shortest-context tier;
- Baidu's time-of-day pricing (08:00–22:00 peak) is not modelled; the off-peak price is used;
- For Alibaba routes only `deepseek-v4.1-flash` has a verified Bailian rate and window; other models reusing DeepSeek rates there are shown as estimates;
- Reference prices go stale when vendors change them; for long-term use, put your own rates in `prices`.

Amounts accumulate per billing currency: a single day may show both `¥` and `$`, with no conversion.

Sources of deviation: actual billing may use discounts or contract rates; DeepSeek days before 2026-09-29 use the older flat price (10–20% off); usage of the same API key by other clients is absent from DSH logs; token accounting differs by about 1%; subscription and self-hosted routes have no per-token amount.

## Data and privacy

Reads:

```
$DSH_HOME/sessions/**/session.jsonl.zstd
$DSH_HOME/sessions/**/session.v4.jsonl.zstd
```

Writes:

```
$DSH_HOME/storages/dsh-usage-heatmap/ledger.json    # per-log parse cache
$DSH_HOME/storages/dsh-usage-heatmap/history.json   # daily totals
```

The browser only calls same-origin local routes: `GET /api/usage-heatmap`, plus `GET /api/dsh-aliyun-coupon/overview` (served by `dsh-aliyun-coupon`, optional) when the voucher integration is on. Neither reaches an external address. The plugin does not read or display API keys; the voucher's AccessKey stays inside the sibling plugin's host process.

Uninstall: remove the entry from the Plugins page, then delete the two files above. Keeping them is harmless and the history is reused after reinstalling.

## Limitations

- Only calls present in DSH session logs are counted.
- The voucher row depends on `dsh-aliyun-coupon` being installed, enabled and configured with its own AccessKey, and on its loopback-only route; it stays hidden when the Web GUI is reached through a reverse proxy or tunnel. That plugin refreshes every 10 minutes and the heatmap only reads its current cache.
- The color scale is relative to the maximum of the viewed month; months are not directly comparable.
- Not rendered when the sidebar is collapsed to the 56px rail.
- The sidebar foot area is shared by all footer plugins (the plugin market included) and cannot be fully separated; spacing and a divider are the only separation.
- Depends on the `sidebar.footer.action` slot and the 0.2.x / 0.3.x session log format; a major DSH upgrade may require adaptation.

## Development

```
index.js             host half: log scan, daily aggregation, /api/usage-heatmap
client.js            browser half: sidebar card, calendar, day detail
cordis.patch.yml     plugin row declaration
locale/{zh,en}.json  plugin page title and description
docs/DETAIL.md       plugin page detail document
```

No build step; both JS files are loaded directly. Syntax check after changes:

```sh
node --check index.js
node --check client.js
node --test test/plugin.test.mjs
```

Both host and browser changes take effect after a DSH restart: when re-enabling or recomposing the plugin the manager may report `restart-required` (it cannot compare loaded modules with the files on disk); restart DSH and then refresh the page.

## License

MIT.
