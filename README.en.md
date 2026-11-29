# dsh-usage-heatmap

A usage heatmap for the DeepSeek Harness sidebar. One square per day, colored by the estimated spend in CNY; click a day to see which models were used and how much each cost.

Built and used daily on DSH `0.2.2-rc.3` (Desktop, Windows).

## Why another one

The existing DSH heatmap plugins each miss something:

- `dsh-heatmap-cost` has the most features (cost coloring, peak/off-peak, multi-agent aggregation) but only scans `session.jsonl.zstd`. DSH 0.2.x writes `session.v4.jsonl.zstd`, so recent days show up empty; its peer ranges also stop at 0.1.0-rc and get rejected on 0.2.x.
- `Seren-715/dsh-token-heatmap` prices things accurately in CNY, but colors by tokens only — the cost is hidden one click deep.
- `dsh-usage-statistics-panel` is thorough but has no money dimension.

This one does a single thing: a sidebar calendar that matches the bill, with both tokens and cost visible. It targets the 0.2.x log format directly, so there is no legacy path to work around.

## What it does

**Two heights.** Expanded it is a month calendar; collapsed it is one line of totals plus the current week. It sits under the workspace list, above the plugin market, and hides itself in the 56px rail.

**The week is the collapsed view.** Monday to Sunday with weekday headers and day numbers, colored per day, today outlined. No week switcher — it follows the calendar, and clicking a square opens that day's detail.

**Cost follows the official price list, peak and off-peak apart.** CNY, `deepseek-flash` at 0.02 / 1 / 4 per 1M tokens (off-peak, peak is double), `deepseek-v4-pro` at 0.15 / 4.5 / 13.5. Peak is Beijing time Mon–Fri 09:00–12:00 and 14:00–18:00; weekends and Chinese public holidays in 2026 are off-peak. Days before 2026-09-29 use that period's flat price.

Cross-checked against the platform bill at one point in time: 915M tokens and ¥42.4 here, 910.7M and ¥43.1 on the platform, a 1–2% gap.

**Deduplication at the event level.** One API call can be persisted in both the legacy log and its v4 copy, and DSH's fork/seed sessions replay the parent's history into the child log. Records are identified by `(time, model, usage)`; about 6,700 of 8,400 records turn out to be duplicates. Without this, a single day could read six times too high.

**History lives with the plugin.** Daily totals go to `history.json`, so days survive log rotation. Archived days never shrink because a log was momentarily unreadable.

**Details are enough to reconcile.** Per day: total tokens, cost, call count, and per-model token/cost rows. `‹ date ›` steps one day at a time and follows the month.

**No network.** It reads local logs and writes two cache files. API keys are not in the logs and are not read.

## Install

Requires DSH 0.2.x. The package name is `@local/dsh-usage-heatmap`; it is not on npm, install from a directory.

Desktop: sidebar **Plugins → Add plugin**, enter the absolute path of this directory, restart DSH (host code), then refresh the page.

CLI:

```sh
dsh plugin --profile desktop add "D:\path\to\dsh-usage-heatmap"
```

If the card does not appear after installing, check that the plugin row is enabled and shows no error. Host changes only load after a restart; refreshing the page alone is not enough.

## Usage

- **Expand / collapse**: click the "Usage heatmap" title.
- **Month**: `‹ 2026-11 ›`, click the month label to jump back to today.
- **Day detail**: click a square. `‹ Back` returns to the calendar; `‹ date ›` steps by day.
- **Palette**: the swatch on the right cycles four data palettes; the choice is kept in localStorage.
- **Official bill**: the footer link opens the DeepSeek platform.
- **Refresh**: every 60 seconds, plus when the page becomes visible or the window gains focus.

## Cost model

| model | cache hit (off/peak) | cache miss (off/peak) | output (off/peak) |
| --- | --- | --- | --- |
| `deepseek-flash` | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
| `deepseek-v4-pro` | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 |

CNY per 1M tokens. Cache writes are charged at the miss price. Unknown model names fall back to the flash price.

These are estimates. Known sources of error: days before 2026-09-29 use the older flat list price (10–20% off); usage from other clients sharing the same API key is not in the DSH logs; token counts come from the `usage` field and differ from the platform's numbers by about 1%.

## Data and privacy

Reads `$DSH_HOME/sessions/**/session.jsonl.zstd` and `session.v4.jsonl.zstd`.

Writes `$DSH_HOME/storages/dsh-usage-heatmap/ledger.json` (per-log parse cache) and `history.json` (daily totals).

The browser only calls the local `GET /api/usage-heatmap` route. No external requests, no key reads.

## Limitations

- Only counts calls present in DSH session logs.
- The color scale is relative to the largest day in the viewed month; months are not directly comparable.
- Not rendered in the 56px rail.
- The sidebar foot is shared by every footer plugin (the plugin market is one of them), so the card cannot be fully detached from it — only spacing and a divider separate them.
- Depends on the `sidebar.footer.action` slot and the 0.2.x session log format; a major DSH upgrade may require changes.

## Development

No build step. `index.js` is the host half (log scan, aggregation, HTTP route), `client.js` the browser half (card, calendar, detail). Syntax check:

```sh
node --check index.js
node --check client.js
```

Host changes need a DSH restart; client changes need a page refresh.

## License

MIT.
