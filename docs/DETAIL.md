# 用量热力图 / Usage heatmap

左侧栏底部的月份日历热力图：一格一天并带日期数字，按 **Token 消耗** 着色；金额按模型来源分别计算，无法计价的来源只显示 token。

## 功能

- 月份日历布局（周一为首列），月份可翻页；收起时显示本周 7 天与周几表头，跨周自动更新。
- 点选某天：当日总量、各币种金额、调用次数、分模型明细（模型 + 来源 + token + 金额/状态）。
- 配色：4 套数据色，选择保存在本地；深浅按当月 token 最大值相对分级。
- 自动刷新：每 60 秒；页面重新可见或窗口获得焦点时也会刷新。
- 折叠侧栏（56px 轨道）时不渲染。

## 计价与降级规则

每个「来源路由 + 模型」按以下顺序确定金额，命中即止：

1. **配置的 provider 覆盖**（`providers.<路由名>`）：可指定币种、是否峰谷、加价倍率、或声明为套餐 / 自部署；
2. **配置的模型价目**（`prices.<通配符>`）：按模型名匹配，可限定 provider；
3. **内置价目**：DeepSeek 官方 CNY 价目（含峰谷与 2026-09-29 前的历史档）；OpenAI / Anthropic / 智谱 / 阿里 / 月之暗面 / 字节豆包 / MiniMax / 百度的一批主流模型内置参考价目（采集于 2026-12-07，标注「估算」）；Gemini 未能核实官方价目，未内置；
4. 未命中任何价目：只统计 token。

对应的显示状态：

| 情况 | 显示 |
|---|---|
| 官方价目 / 用户配置价目 | Token + 金额（按照价目结算的币种） |
| 内置参考价目（非 DeepSeek） | Token + 金额，并标注「估算」 |
| 套餐 / 订阅制 | Token，标注「套餐」，不计金额 |
| 自部署 | Token，标注「自部署」，不计金额 |
| 未收录模型 | Token，标注「未定价」 |

金额始终按模型提供方的结算币种分别累计，面板不做汇率折算：同一天可能同时出现 `¥` 与 `$` 两行金额。token 只用于着色与总量比较。

## 配置

写进 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（宿主代码改动或配置改动后需重启 DSH）：

```yaml
- id: usage-heatmap
  config:
    providers:
      # 中转/镜像：按官方价目加价 1.2 倍，且没有峰谷
      my-relay:
        kind: relay
        currency: CNY
        scale: 1.2
        peak: false
      # 本地推理：只统计 token
      local-vllm:
        kind: self-hosted
      # 订阅制（Claude Pro / GLM 编码套餐等）：只统计 token
      my-subscription:
        kind: subscription
    prices:
      # 自定义模型价目，单位：元或美元 / 百万 token
      'gpt-5*':
        currency: USD
        hit: 1.25
        miss: 2.5
        out: 10
      'claude-*':
        currency: USD
        hit: 0.3
        miss: 3
        out: 15
      'my-vendor-model':
        currency: CNY
        hit: 0.1
        miss: 1
        out: 2
        provider: my-relay   # 只对这一条来源生效
```

`prices` 的键支持 `前缀*`、`*后缀`、`*包含*` 与精确匹配；`providers` 的键是会话日志里的 provider 路由名（如 `deepseek-official`、`deepseek-account`，或 pi-ai 里自定义的路由名）。

## 数据来源与去重

- 只读 `$DSH_HOME/sessions/**/session*.jsonl.zstd`（含 `session.v4.jsonl.zstd` 多帧 zstd）。
- 读取 `data.usage`（输入 / 缓存读 / 缓存写 / 输出）与 `data.message.source`（provider、model）。
- 按 `(时间, 模型, 用量)` 去重：旧格式与 v4 副本、fork/seed 会话复制的历史只计一次。
- 聚合缓存 `ledger.json`（按文件 size+mtime 增量）；每日汇总另存 `history.json`，日志清理后仍可查。

## 日期跨度

面板没有时间跨度上限，可一直向前翻月；最早日期取决于本机保留的会话日志（当前为 2026-08-31），之后的数据由 `history.json` 永久保留。

## 已知限制

- DSH 日志不含成本字段，金额均为按价目估算；实际扣费以各厂商账单为准。
- 插件内部直接发 HTTP 的模型调用（例如 vision-router 调 GLM）不写入会话日志，无法统计。
- 内置的非 DeepSeek 价目是采集时的官方刊例价，价格调整后需更新插件或自行配置 `prices`。
- 长上下文分档的模型按最短上下文档计价；百度的分时计费未建模，按平峰价计算；OpenAI / Anthropic 的缓存写入使用各自的写作价（未提供时按未命中价）。
- 套餐/订阅制只有在配置了 `kind: subscription` 时才标为套餐；插件不读取套餐额度，也不估算剩余量。
- 色阶按所查看月份的 token 最大值相对分级，不同月份不可直接比较。
