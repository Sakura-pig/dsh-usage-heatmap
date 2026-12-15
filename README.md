# dsh-usage-heatmap

DeepSeek Harness 侧栏用量热力图。按天统计 token 与人民币估算花费，支持查看单日分模型明细。

适用版本：DSH 0.2.2-rc.3 及以上、0.4.0 以下（含 0.3.0-rc.1）。已验证 0.2.2-rc.3、0.2.2-rc.5、0.3.0-rc.1，Windows 桌面版。

## 与同类插件的差异

- `dsh-heatmap-cost`：覆盖金额着色、峰谷计价与多数据源聚合；扫描目标为 `session.jsonl.zstd`，不识别 DSH 0.2.x 的 `session.v4.jsonl.zstd`；peer 声明为 0.1.0-rc 系列，在 0.2.x 上无法通过版本检查。
- `Seren-715/dsh-token-heatmap`：人民币价目实现完整；着色维度为 token，金额需进入单日视图查看。
- `dsh-usage-statistics-panel`：统计维度完整，不含金额。

本插件按 0.2.x / 0.3.x 的 session.v4 日志格式实现，不包含旧格式的兼容分支。

## 功能

**侧栏常驻，两种状态。** 展开为月历；收起为一行汇总与当周 7 天。位置在工作区列表下方、用户上方；侧栏折叠为 56px 轨道时不渲染。

**收起状态显示当周。** 周一至周日排列，含周几表头与日期数字，按 token 着色，当天带描边。日期以当天为基准计算，跨周自动更新。点击任一天展开，并进入该日明细。

**按模型来源分别计价。** 金额按「来源路由 + 模型」解析，命中顺序为：配置的 provider 覆盖 → 配置的模型价目 → 该路由的价目表 → 内置价目 → 未收录。峰谷时段属于路由：DeepSeek 路由使用官方时段（北京时间周一至周五 09:00–12:00、14:00–18:00；周末与 2026 年法定节假日按谷价；2026-09-29 之前使用当时的单档价目），阿里云路由（`qianwen`、`aliyun`、`bailian`、`dashscope`）使用百炼时段（北京时间 22:00–次日 08:00 为闲时，其余为忙时，周末与节假日不豁免）。其它厂商的金额按其结算币种单独累计，面板不做汇率折算。

**无法计价时降级显示，不虚构金额。**

| 情况 | 显示 |
| --- | --- |
| 官方价目 / 自定义价目 | Token + 金额 |
| 内置参考价目（非 DeepSeek） | Token + 金额，标注「估算」 |
| 套餐 / 订阅制 | Token，标注「套餐」 |
| 自部署 | Token，标注「自部署」 |
| 未收录模型 | Token，标注「未定价」 |

与平台账单在同一时间点比对：本插件 915M tokens、¥42.4，平台 910.7M、¥43.1，差异 1–2%。

**事件级去重。** 同一调用可能同时存在于旧格式日志与 v4 副本中；DSH 的 fork / seed 会话会将父会话历史复制到子日志。按 `(时间, 模型, 用量)` 去重，8,400 条记录中识别出 6,700 余条重复。

**历史数据独立存储。** 按天汇总写入 `history.json`，会话日志清理或轮转后仍可查询。归档日按 token 总数取较大者，避免日志临时不可读时已有数据被覆盖。

**单日明细。** 展示当日总量、各币种金额、调用次数，以及分模型的 token、金额与计价状态；`‹ 日期 ›` 按天前后切换，跨月时月份同步。

**可与 `dsh-aliyun-coupon` 协同。** 侧栏同时启用该插件时，热力图读取其同源路由的缓存快照，在汇总下方显示阿里云代金券余额与按近 7 天阿里云路由估算的可用天数，并在单日明细中标注当日可由代金券抵扣的估算金额。未安装、未配置 AccessKey 或请求不到它时不显示该行；它最近一次刷新失败时保留上次数值，并在悬停中标注失败，不影响其余功能。见下文「与 dsh-aliyun-coupon 协同」。

**不访问外部网络。** 仅读取本机日志、写入两个缓存文件，并在启用协同时请求本机同源路由。API key 不在会话日志中，插件不读取密钥。

## 安装

要求 DSH 0.2.2-rc.3 及以上（0.4.0 以下）。包名为 `@local/dsh-usage-heatmap`，未发布至 npm。可通过 GitHub 仓库地址或 Releases 中的压缩包安装。

从仓库地址安装（推荐，升级时重新执行一次即可）：

```sh
dsh plugin --profile desktop add https://github.com/Sakura-pig/dsh-usage-heatmap
```

桌面版手动安装：

1. 下载 [Releases](https://github.com/Sakura-pig/dsh-usage-heatmap/releases) 中的 `dsh-usage-heatmap-0.3.0.zip` 并解压，或直接使用 git 克隆的目录；
2. 侧栏「插件」→ 添加插件，填写目录的绝对路径；
3. 重启 DSH（宿主侧代码更新），刷新页面。

```sh
dsh plugin --profile desktop add "D:\path\to\dsh-usage-heatmap"
```

若侧栏未出现卡片，先确认插件页中该项为启用状态且无报错。宿主代码更新需要重启，仅刷新页面不会加载新的宿主模块。

## 使用

- **展开 / 收起**：点击「用量热力图」标题。收起后显示标题、当周 7 天、图例与今日 / 近 7 天 / 近 30 天汇总。
- **切换月份**：`‹ 2026年11月 ›`；点击月份标题回到当前月。
- **查看单日**：点击日期格。明细中 `‹ 返回` 回到月历，`‹ 日期 ›` 按天切换。
- **切换配色**：标题右侧的色块，循环 4 套数据色，选择保存在 localStorage。
- **查看官方账单**：底部「详细内容查询 DeepSeek 开放平台」。
- **刷新**：每 60 秒请求一次；页面重新可见或窗口获得焦点时也会请求。

## 配置

写入 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（改完需重启 DSH）：

```yaml
- id: usage-heatmap
  config:
    providers:
      # 中转：按官方价目加价 1.2 倍，且没有峰谷
      my-relay: { kind: relay, currency: CNY, scale: 1.2, peak: false }
      # 本地推理：只统计 token
      local-vllm: { kind: self-hosted }
      # 订阅制：只统计 token
      my-subscription: { kind: subscription }
    prices:
      'gpt-5*': { currency: USD, hit: 1.25, miss: 2.5, out: 10 }
      'claude-*': { currency: USD, hit: 0.3, miss: 3, out: 15 }
      'my-vendor-model': { currency: CNY, hit: 0.1, miss: 1, out: 2, provider: my-relay }
    coupon:
      enabled: true            # 设为 false 关闭代金券协同
      route: /api/dsh-aliyun-coupon/overview
      windowDays: 7            # 计算日均消耗的窗口，1–90 天
      providers: [qianwen]     # 可由代金券抵扣的路由；缺省自动取阿里云路由
```

`prices` 的键支持 `前缀*`、`*后缀`、`*包含*` 与精确匹配，值是该模型每百万 token 的 命中 / 未命中 / 输出 价格；`provider` 可选，用于只对某个来源生效。`providers` 的键是日志里的 provider 路由名（如 `deepseek-official`、`deepseek-account`，或 pi-ai 中自定义的路由名）。

## 与 dsh-aliyun-coupon 协同

[dsh-aliyun-coupon](https://github.com/fvvef121-cell/dsh-aliyun-coupon) 用只读 RAM AccessKey 查询阿里云卡券余额，并在同一侧栏页脚渲染余额卡片。热力图**不直接访问阿里云，也不读取它的 AccessKey**：浏览器向该插件已注册的同源只读路由 `GET /api/dsh-aliyun-coupon/overview` 取一次缓存快照（该路由只接受回环地址直连，并拒绝带转发头的请求）。

读到快照后，面板在汇总下方增加一行：

```
代金券 ¥297.60 · 约可用 116 天
```

悬停显示余额、面值、已用额度、到期日、估算口径，以及数据来自该插件与它的更新时间。可用天数的口径是「近 `windowDays` 天中有用量的日子，日均消耗」，并受到期日封顶；窗口内没有可抵扣路由的用量时只显示余额。点选某天时，若当日有可抵扣路由的估算金额，明细行尾追加 `代金券可抵扣 ¥x.xx`（取当日可抵扣路由估算金额、当前余额与到期日三者中的较小值）。

默认把 `qianwen`、`aliyun`、`bailian`、`dashscope` 等阿里云路由视为可抵扣路由（与计价所用的路由档案一致），可用 `coupon.providers` 覆盖。该行只作参考：实际抵扣以阿里云账单为准；`dsh-aliyun-coupon` 未安装、未配置 AccessKey、或请求不到它（含经反向代理/隧道访问 Web GUI）时，该行不显示；它自身最近一次刷新失败时保留上次数值，并在悬停中标注失败。

关闭协同：在配置里写 `coupon: { enabled: false }`。

## 金额口径

### DeepSeek 官方（内置，人民币）

| 模型 | 缓存命中（谷/峰） | 未命中（谷/峰） | 输出（谷/峰） |
| --- | --- | --- | --- |
| `deepseek-flash`、`deepseek-v4.1-flash` | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
| `deepseek-v4-pro` | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 |

单位：元 / 百万 token。缓存写入按未命中价计。

### 阿里云（百炼 / 千问AI平台，按路由内置）

路由名匹配 `qianwen`、`aliyun`、`bailian`、`dashscope` 时，按阿里云百炼「华北2（北京）」刊例价计价（采集于 2026-12-16）：

| 模型 | 缓存命中（闲/忙） | 未命中（闲/忙） | 输出（闲/忙） |
| --- | --- | --- | --- |
| `deepseek-v4.1-flash`（含 `-1017`、`-1214` 快照） | 0.02 / 0.04 | 1 / 2 | 4 / 8 |

单位：元 / 百万 token。**闲时为 UTC+8 22:00 至次日 08:00，其余时段为忙时；周末与法定节假日不豁免**。不带日期后缀的 `deepseek-v4.1-flash` 在 2026-12-22 起由 `-1017` 快照切到 `-1214`，价格不变。来源：<https://docs.bailian.console.aliyun.com/zh/model-studio/deepseek-v4-1-flash.md>。

`deepseek-v4.1-flash` 在 DeepSeek 官方与阿里云百炼两处的刊例价相同，差别只在时段划分；走哪家路由就按哪家的时段分桶。该路由上未收录在阿里云价目表内的模型（如 `deepseek-v4-pro`、`qwen4-max`）沿用全局价目并标注「估算」，因为两家的价格未证实相同。

### 其它来源

内置参考价目（采集日期 2026-12-07，均标注「估算」）：

| 厂商 | 模型 | 币种 |
| --- | --- | --- |
| OpenAI | `gpt-6.2-astra`、`gpt-6-astra`、`gpt-6.1-sol`、`gpt-6.2-sol`、`gpt-6.1-terra`、`gpt-6-luna`、`gpt-5.6-sol/terra/luna` | USD |
| Anthropic | `claude-fable-5.2`、`claude-opus-5.5`、`claude-sonnet-5.5`、`claude-haiku-5.5`，以及 `claude-opus-5`、`claude-sonnet-5`、`claude-haiku-4.5` | USD |
| 智谱 | `glm-5.4/5.3/5.2`、`glm-5.3-flash(x)`、`glm-5.1`、`glm-4.7`、`glm-4.6v` | CNY |
| 阿里 | `qwen4-max`、`qwen3.8-max`、`qwen3.7-plus`、`qwen3.8-flash` | CNY |
| 月之暗面 | `kimi-k3.1-pro(-highspeed)`、`kimi-k3` | CNY |
| 字节豆包 | `doubao-seed-2.1-pro/lite`、`doubao-seed-2.0-pro/mini` | CNY |
| MiniMax | `minimax-m4`、`minimax-m3.1-flash`、`minimax-m3` | CNY |
| 百度 | `ernie-5.5-flash` | CNY |

未收录的模型只统计 Token，不给金额。Gemini 的官方价目在采集时无法访问，因此未内置，需自行配置 `prices`。

已知口径差异：

- OpenAI / Anthropic 的缓存写入按其官方规则单独计价（默认写作价，未配置时按未命中价）；
- 有长上下文分档的模型按**最短上下文档**计价；
- 百度的分时计费（08:00–22:00 高峰）未建模，按平峰价计算；
- 阿里云路由只核实了 `deepseek-v4.1-flash` 的价目与时段；该路由上其它沿用 DeepSeek 价目的模型按估算标注；
- 参考价目会随厂商调价失效，长期使用建议在 `prices` 里写自己的价目。

金额按提供方结算币种分别累计，同一天可能同时显示 `¥` 与 `$`，不做汇率折算。

偏差来源：实际扣费可能使用折扣或协议价；2026-09-29 之前的 DeepSeek 日期按旧价目计算（与账单差 10–20%）；共用同一 API key 的其它客户端不在 DSH 日志中；token 口径与平台相差约 1%；套餐 / 自部署没有按量金额。

## 数据与隐私

读取：

```
$DSH_HOME/sessions/**/session.jsonl.zstd
$DSH_HOME/sessions/**/session.v4.jsonl.zstd
```

写入：

```
$DSH_HOME/storages/dsh-usage-heatmap/ledger.json    # 每个日志文件的解析结果缓存
$DSH_HOME/storages/dsh-usage-heatmap/history.json   # 按天的历史汇总
```

浏览器端仅请求本机同源接口：`GET /api/usage-heatmap`；启用代金券协同时再加一个 `GET /api/dsh-aliyun-coupon/overview`（由 `dsh-aliyun-coupon` 提供，可关）。两者都不访问外部地址。插件不读取 API key，也不显示密钥；代金券的 AccessKey 始终留在 `dsh-aliyun-coupon` 的宿主进程里。

卸载：在插件页移除，然后删除上述两个文件。保留文件不影响后续安装，历史数据会继续使用。

## 已知限制

- 仅统计 DSH 会话日志中存在的调用。插件内部直接发 HTTP 的模型调用（例如 vision-router 调 GLM）不写日志，无法统计。
- 金额是估算：DSH 日志不含成本字段，所有金额都由价目表换算。
- 套餐 / 订阅制只标记「套餐」，插件不读取额度，也不估算剩余量。
- 代金券行依赖同机安装并启用的 `dsh-aliyun-coupon`（及它自己的 AccessKey 配置），且它的路由只接受回环直连；经反向代理或隧道访问 Web GUI 时该行不显示。代金券数据由它每 10 分钟刷新一次，热力图只读取它当前的缓存。
- 色阶按所查看月份的 token 最大值相对分级，不同月份的深浅不可直接比较。
- 侧栏折叠为 56px 轨道时不渲染。
- 侧栏底部区域由所有 footer 插件共用（插件市场也在其中），无法与本插件完全分离，仅以间距和分隔线区分。
- 依赖 DSH 侧栏的 `sidebar.footer.action` 插槽与 0.2.x / 0.3.x 会话日志格式，DSH 大版本升级后可能需要适配。

## 开发

```
index.js             宿主侧：扫描会话日志、按天聚合、提供 /api/usage-heatmap
client.js            浏览器侧：侧栏卡片、月历、单日明细
cordis.patch.yml     插件行声明
locale/{zh,en}.json  插件页标题与描述
docs/DETAIL.md       插件页详细说明
```

无构建步骤，两个 JS 文件直接加载。修改后执行语法检查：

```sh
node --check index.js
node --check client.js
node --test test/plugin.test.mjs
```

改动（宿主侧与浏览器侧）经 DSH 重启生效：在插件页重新启用或重组合本插件时，若管理器报告 `restart-required`（无法对比已加载模块与磁盘文件），请重启 DSH 后再刷新页面。

## License

MIT，见 [LICENSE](LICENSE)。
