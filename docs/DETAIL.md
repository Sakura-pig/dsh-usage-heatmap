# 用量热力图

左侧栏底部的月份日历热力图：一格一天并带日期数字，按 **Token 消耗** 着色；金额按「来源路由 + 模型」估算，无法计价的来源只显示 token。点选某天查看当日分模型明细。

## 功能

| 项 | 说明 |
| --- | --- |
| 位置 | 侧栏底部（`sidebar.footer.action`，在「插件市场」之上）；侧栏折叠为 56px 轨道时不渲染 |
| 展开态 | 月份日历（周一为首列），月份可翻页，点标题回到当月 |
| 收起态 | 标题、本周 7 天与周几表头、图例、今日 / 近 7 天 / 近 30 天汇总；跨周自动更新 |
| 单日明细 | 当日总量、各币种金额、调用次数、分模型 token 与金额 / 状态；`‹ 返回` 与 `‹ 日期 ›` 按天切换 |
| 配色 | 4 套数据色，选择保存在 localStorage；深浅按所查看月份的 token 最大值相对分级 |
| 刷新 | 每 60 秒一次；页面重新可见或窗口获得焦点时也会刷新 |

## 计价规则

每个「来源路由 + 模型」按以下顺序确定金额，命中即止：

| 顺序 | 来源 | 说明 |
| --- | --- | --- |
| 1 | 配置的 provider 覆盖 | `providers.<路由名>`：币种、是否峰谷、加价倍率，或声明为套餐 / 自部署 |
| 2 | 配置的模型价目 | `prices.<通配符>`：按模型名匹配，可限定 provider |
| 3 | 该路由的价目表 | 目前为阿里云路由（`qianwen`、`aliyun`、`bailian`、`dashscope`）的 `deepseek-v4.1-flash`（含 `-1017`、`-1214` 快照） |
| 4 | 内置价目 | DeepSeek 官方 CNY 价目（含峰谷与 2026-09-29 前的历史档）；其余厂商的参考价目（采集于 2026-12-07，标注「估算」） |
| 5 | 未收录 | 只统计 token |

峰谷时段属于**路由**，不属于模型：

| 路由 | 闲时 / 谷时 | 忙时 / 峰时 | 周末与节假日 |
| --- | --- | --- | --- |
| DeepSeek（`deepseek-*`） | 其余时段 | 北京时间 09:00–12:00、14:00–18:00（周一至周五） | 按谷价 |
| 阿里云（`qianwen` 等） | 北京时间 22:00–次日 08:00 | 其余时段 | **不豁免** |

阿里云路由的价目（元 / 百万 token）：

| 模型 | 缓存命中（闲 / 忙） | 未命中（闲 / 忙） | 输出（闲 / 忙） |
| --- | --- | --- | --- |
| `deepseek-v4.1-flash` | 0.02 / 0.04 | 1 / 2 | 4 / 8 |

> 该模型在 DeepSeek 官方与阿里云百炼的刊例价相同，差别只在时段划分。走阿里云路由但未收录在它价目表内的模型（如 `deepseek-v4-pro`、`qwen4-max`）沿用全局价目，并降级为「估算」，因为两家价格未证实相同。

对应的显示状态：

| 情况 | 显示 |
| --- | --- |
| 官方价目 / 用户配置价目 | Token + 金额（按照价目结算的币种） |
| 内置参考价目、跨厂商沿用价目、旧归档分桶 | Token + 金额，标注「估算」 |
| 套餐 / 订阅制 | Token，标注「套餐」，不计金额 |
| 自部署 | Token，标注「自部署」，不计金额 |
| 未收录模型 | Token，标注「未定价」 |

金额始终按结算币种分别累计，面板不做汇率折算：同一天可能同时出现 `¥` 与 `$`。

## 配置

写进 `$HOST_HOME/profiles/<profile>/cordis.patch.yml`（改完需重启 dsh）：

```yaml
- id: usage-heatmap
  config:
    providers:
      # 中转 / 镜像：官方价目加价 1.2 倍，且没有峰谷
      my-relay:
        kind: relay
        currency: CNY
        scale: 1.2
        peak: false
      # 本地推理：只统计 token
      local-vllm:
        kind: self-hosted
      # 订阅制：只统计 token
      my-subscription:
        kind: subscription
    prices:
      'gpt-5*':
        currency: USD
        hit: 1.25
        miss: 2.5
        out: 10
      'my-vendor-model':
        currency: CNY
        hit: 0.1
        miss: 1
        out: 2
        provider: my-relay   # 只对这一条来源生效
    coupon:
      enabled: true            # 设为 false 关闭代金券协同
      route: /api/dsh-aliyun-coupon/overview
      windowDays: 7            # 估算日均消耗的窗口，1–90 天
      providers: [qianwen]     # 可由代金券抵扣的路由；缺省自动取阿里云路由
```

| 键 | 取值 | 说明 |
| --- | --- | --- |
| `providers.<路由名>` | `relay` / `subscription` / `self-hosted`，`currency`、`scale`、`peak`、`quotaTokensPerMonth` | 路由级覆盖 |
| `prices.<通配符>` | `hit` / `miss` / `out`（每百万 token）、`currency`，可选 `provider` | 模型级价目；通配符支持 `前缀*`、`*后缀`、`*包含*` 与精确匹配 |
| `coupon.enabled` | 默认 `true` | 关闭代金券协同 |
| `coupon.route` | 默认同源路径 | 只接受以单个 `/` 开头的同源路径；`//host`、反斜杠与完整 URL 会回退默认值 |
| `coupon.windowDays` | 默认 7，1–90 | 估算日均消耗的窗口 |
| `coupon.providers` | 路由名数组 | 视为可由代金券抵扣的路由；缺省自动识别阿里云路由 |

## 代金券协同（可选）

同机安装并启用 `dsh-aliyun-coupon` 且它已配置只读 AccessKey 时，热力图可在汇总下方增加一行代金券信息。

- **数据通道**：浏览器向该插件的同源只读路由 `GET /api/dsh-aliyun-coupon/overview` 取一次缓存快照。热力图不访问阿里云，也不读取对方的 AccessKey；该路由只接受回环直连。
- **显示内容**：`代金券 ¥297.60 · 约可用 119 天`。悬停显示余额、面值、已用、到期日与估算口径。
- **出现的条件**：余额大于 0、未到期，且窗口内存在可抵扣路由的用量——三项都满足时这一行才出现。没有内容（未装插件、未配置、余额为 0、已过期、窗口内没有可抵扣用量）时整行不显示，只显示其余内容。
- **可用天数**：窗口内「有用量的天数」的日均消耗外推，按整日计算并受到期日封顶。
- **单日明细**：当日有可抵扣路由的估算金额时，明细行尾追加 `代金券可抵扣 ¥x.xx`（当日估算、当前余额与到期日三者取小）；快照过期则不标注。
- **口径**：抵扣金额为估算，实际扣减以阿里云账单为准。

## 数据与缓存

| 类型 | 路径 | 说明 |
| --- | --- | --- |
| 读 | `$HOST_HOME/sessions/**/session*.jsonl.zstd` | 含 `session.v4.jsonl.zstd` 多帧 zstd |
| 读 | `data.usage`、`data.message.source` | 输入 / 缓存读 / 缓存写 / 输出，以及 provider、model |
| 写 | `$HOST_HOME/storages/dsh-usage-heatmap/ledger.json` | 按文件 size + mtime 增量的解析缓存 |
| 写 | `$HOST_HOME/storages/dsh-usage-heatmap/history.json` | 按天历史汇总，日志清理后仍可查 |

去重键为 `(provider, 时间, 模型, 用量)`：旧格式与 v4 副本、fork / seed 会话复制的历史只计一次。历史归档为 v3，v1 / v2 仍可读入；旧归档中阿里云路由的分桶沿用旧全局规则，保留 legacy 标记并按「估算」显示。

## 日期跨度

面板没有时间跨度上限，可一直向前翻月；最早日期取决于本机保留的会话日志，之后的数据由 `history.json` 永久保留。

## 已知限制

- dsh 日志不含成本字段，金额均为按价目估算；实际扣费以各厂商账单为准。
- 插件内部直接发 HTTP 的模型调用（例如 vision-router 调 GLM）不写入会话日志，无法统计。
- 内置的非 DeepSeek 价目是采集时的官方刊例价；调价后需更新插件或自行配置 `prices`。
- 阿里云路由只核实了 `deepseek-v4.1-flash` 的刊例价与时段；该路由上其它模型按全局价目估算。
- 长上下文分档的模型按最短上下文档计价；百度的分时计费未建模，按平峰价计算；OpenAI / Anthropic 的缓存写入使用各自的写作价（未提供时按未命中价）。
- 套餐 / 订阅制只有在配置了 `kind: subscription` 时才标为套餐；插件不读取套餐额度，也不估算剩余量。
- 代金券行依赖同机安装并启用的 `dsh-aliyun-coupon`，且它的路由只接受回环直连；经反向代理或隧道访问 Web GUI 时不显示。
- 色阶按所查看月份的 token 最大值相对分级，不同月份不可直接比较。
