# dsh-usage-heatmap

A usage heatmap for the DeepSeek Harness sidebar. It aggregates tokens and estimated CNY spend per day, with per-model detail for a selected day.

Target: DSH 0.2.x. Developed and verified on 0.2.2-rc.3, Windows Desktop.

## Comparison with similar plugins

- `dsh-heatmap-cost`: covers cost coloring, peak/off-peak pricing and multi-source aggregation; it scans `session.jsonl.zstd` and does not read `session.v4.jsonl.zstd` written by DSH 0.2.x; its peer ranges target 0.1.0-rc and fail the version check on 0.2.x.
- `Seren-715/dsh-token-heatmap`: full CNY price handling; colors by tokens, so cost requires opening a day.
- `dsh-usage-statistics-panel`: complete usage statistics without a money dimension.

This plugin targets the 0.2.x log format and contains no legacy branch.

## Features

**Persistent sidebar card, two states.** Expanded it shows a month calendar; collapsed it shows one summary line plus the current week. It is placed below the workspace list and above the plugin market, and is not rendered when the sidebar is collapsed to the 56px rail.

**The collapsed state shows the current week.** Monday to Sunday with weekday headers and day numbers, colored by cost, today outlined. Dates are derived from the current day, so the week advances automatically. Clicking a day expands the card and opens that day's detail.

**Cost follows the official price list with peak/off-peak split.** Currency is CNY. `deepseek-flash`: 0.02 cache hit, 1 cache miss, 4 output (CNY per 1M tokens, off-peak; peak is double). `deepseek-v4-pro`: 0.15 / 4.5 / 13.5. Peak hours are Beijing time Mon–Fri 09:00–12:00 and 14:00–18:00; weekends and Chinese public holidays in 2026 use off-peak prices. Days before 2026-09-29 use the flat price in effect at that time.

Comparison with the platform bill at one point in time: 915M tokens and ¥42.4 here, 910.7M and ¥43.1 on the platform, a 1–2% difference.

**Deduplication at the event level.** One call can be persisted both in the legacy log and its v4 copy, and fork/seed sessions copy the parent history into the child log. Records are identified by `(time, model, usage)`; 6,700 duplicates were identified among 8,400 records.

**History is stored separately.** Daily totals are written to `history.json` and remain queryable after session logs are cleaned or rotated. An archived day is kept at the larger token total, so a temporarily unreadable log cannot overwrite existing data.

**Per-day detail.** Total tokens, cost, call count, and per-model token and cost; `‹ date ›` steps by day and follows the month.

**No external requests.** It reads local logs and writes two cache files. API keys are not present in session logs and are not read by the plugin.

## Install

Requires DSH 0.2.x. Package name is `@local/dsh-usage-heatmap`; it is not published to npm. Install from the Git repository or from the archive attached to a Release.

From the repository (recommended; re-run to upgrade):

```sh
dsh plugin --profile desktop add https://github.com/Sakura-pig/dsh-usage-heatmap
```

Desktop, manual:

1. Download `dsh-usage-heatmap-0.1.10.zip` from [Releases](https://github.com/Sakura-pig/dsh-usage-heatmap/releases) and extract it, or use a git clone;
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

## Cost model

| Model | Cache hit (off/peak) | Cache miss (off/peak) | Output (off/peak) |
| --- | --- | --- | --- |
| `deepseek-flash` | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
| `deepseek-v4-pro` | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 |

CNY per 1M tokens. Cache writes are charged at the miss price. Unknown model names fall back to the flash price.

Values are estimates; actual billing follows the platform. Main sources of deviation:

- Days before 2026-09-29 use the earlier flat price (0.05 / 1.5 / 4.5) and differ from the actual bill by 10–20%;
- Usage of the same API key by other clients is not present in DSH logs and cannot be counted;
- Token counts come from the `usage` field and differ from platform accounting by about 1%.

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

The browser only calls the local `GET /api/usage-heatmap` route and makes no external requests. The plugin does not read or display API keys.

Uninstall: remove the entry from the Plugins page, then delete the two files above. Keeping them is harmless and the history is reused after reinstalling.

## Limitations

- Only calls present in DSH session logs are counted.
- The color scale is relative to the maximum of the viewed month; months are not directly comparable.
- Not rendered when the sidebar is collapsed to the 56px rail.
- The sidebar foot area is shared by all footer plugins (the plugin market included) and cannot be fully separated; spacing and a divider are the only separation.
- Depends on the `sidebar.footer.action` slot and the 0.2.x session log format; a major DSH upgrade may require adaptation.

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
```

Host changes require a DSH restart; client changes only require a page refresh.

## License

MIT.
