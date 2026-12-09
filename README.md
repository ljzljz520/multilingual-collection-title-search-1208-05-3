# 多语言藏品题名查询

面向多语种编目的题名与描述检索工具。输入一个短译名（如“雪壶”）或一段六十词介绍，得到前十个候选，并逐条显示它们的原馆藏号。支持三种查询方式：

- **单查** — 一个输入，一个语种。
- **等长小组** — 同语种、至多 8 项的一批，每项独立评分。
- **跨语种混组** — 至多 8 项，每项可选自己的语种。

无第三方依赖，只需 Node.js ≥ 18。

## 运行

```bash
node tools/make-fixtures.js   # 生成 40 条固定对照查询（已提交）
npm test                      # 19 项不变量、一致性与边界测试
bash scripts/serve.sh         # 四工作进程，默认 127.0.0.1:8600
```

浏览器打开 `http://127.0.0.1:8600/`。对照页在 `/fixtures.html`，可一键实跑校验。

单独启动（不 cluster）：`node server.js`（`PORT`、`WORKERS` 可调）。

## 语料

`src/catalog/generator.js` 确定性生成 6000 件作品，每件带五种语言（zh/en/fr/de/ja）的译名与介绍：

- 译名是短名，如 `雪壶`、`snow pot`、`pot neige`。
- 介绍恰好六十个以空白分隔的词；第 60 个词是“母题+器形”的复合词（如 `梅壶`），因此末词对检索有实际贡献。
- 每个候选的原馆藏号（`primaryAccession`）在全库唯一，另附四个辅助馆藏号。
- 少量作品某一语种的译名为空，用于覆盖空译名。

因为语料由同一“概念”逐语种渲染，跨语种结果是可核对的真值，而不是猜测。

## 检索

`src/search/tokenizer.js` 对拉丁文本做去音标、小写与分词；对汉字/假名同时产出单字与相邻二元词，所以 `雪壶` 可作 `雪`、`壶`、`雪壶` 三路命中。`tokenizeFields` 截断长介绍时会额外保留最后一个字段，确保“末词仍参与检索”。

`src/search/index.js` 为每种语言建一份倒排索引，BM25 打分并给题名词更高权重，同分以作品 id 稳定排序。

`src/search/engine.js` 的批处理保证来源即得：每个输入只用自己的词项评分，唯一的可复用状态是按语言分配、每次使用前清零的分数缓冲。因此：

- 把同一输入在批中前后移动，候选次序与归属不变；
- 改变邻项长度（含空输入与短名），该输入的结果不变；
- 混组中每项的结果与其单查结果逐位相同。

## 40 条固定对照查询

`fixtures/queries.json` 由 `tools/make-fixtures.js` 生成并提交，覆盖短译名（五语种）、六十词介绍（六件作品 × 五语种）、空译名（三条），以及恰好满 8 项的等长小组与跨语种混组。每条都存了预期的前十候选（序号、作品 id、馆藏号、分数）。

- `npm test` 会用当前索引重放并逐字段比对。
- `/api/fixtures/verify` 在运行中的服务上做同样的实跑校验。

## 接口

```
POST /api/search
  { "mode": "single", "lang": "auto|zh|en|fr|de|ja",
    "input": { "text": "...", "fieldLimit": 60 } }
  { "mode": "equal", "lang": "zh", "inputs": [{ "id": "g0", "text": "..." }] }
  { "mode": "mixed", "inputs": [{ "id": "m0", "lang": "fr", "text": "..." }] }
```

响应含 `candidates`（单查）或 `groups[]`（小组，每项前十）与 `merged`（合并视图，仅供浏览）；每个候选带 `accession` 与其全部 `accessions`。

其他：`GET /healthz`、`GET /api/languages`、`GET /api/fixtures`、`GET /api/fixtures/verify`。
`fieldLimit` 只保留前 N 个字段并始终保留最后字段；`0` 或省略表示使用全文。

## 性能

`bench/load.js` 启动四工作进程的集群，按 50 请求/秒的绝对节拍发送，统计完整结果（含整段介绍与小组）的 HTTP 端到端延迟。

```bash
npm run bench            # 30 秒
```

预算为 P99 ≤ 240 毫秒。本机（10 核 aarch64）实测：

```
workers=4  achievedQps=50  requests=1000  errors=0
p50=3.4ms  p95=25ms  p99=28ms  max=31ms
```

## 测试

```bash
npm test          # 编目不变量、分词、单查、批不变量、混组、40 条固定对照
npm run test:ui   # 在 DOM 桩里驱动 public/app.js 跑三种模式（需先启动服务）
```

`test/ui-harness.js` 不依赖浏览器：它用最小 DOM 桩执行真实的前端脚本并打到运行中的 API，验证三种模式的请求体与渲染结果。
