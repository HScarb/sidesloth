# 性能 bench

`pnpm bench` 在生产构建上量性能门槛，任何一项不达标就失败；再构建一个故障版本，确认 bench 能抓到人为加入的卡顿。
门槛来自[代码规范](../code-standards.md#性能门槛)与 M0 计划 §6.3，写在 [gates](../../bench/gates.ts)，只能收紧。

## 事实来源

[run.ts](../../bench/perf/run.ts) 用 [launch](../../bench/lib/launch.ts) 以全新临时配置把
`apps/extension/.output/chrome-mv3` 装进 Playwright Chromium，夹具页由路由在本机返回，其他请求一律拦下并计为失败。
[metrics](../../bench/lib/metrics.ts) 在页面里注册长任务和 Event Timing 观察器（`durationThreshold: 16`，默认的 104ms
会漏掉 50 到 104ms 的输入）。低于 16ms 的交互不会上报，所以 metrics 另外在页面里数实际到达的输入（按 `input` 事件数字符：Playwright 输入中文时不产生按键事件）与点击：
字符全部到达但没有上报时记为 16ms（都比阈值快），没有全部到达时记为"未测得"（NaN），该项门槛失败。
键盘与聚焦输入框的点击分开报数，门槛仍按两者合在一起的 P95。每项 3 次预热加 30 次，取 P95。

## 运行路径

| 场景 | 怎么量 | 门槛 |
| --- | --- | --- |
| 冷启动到可输入 | 新标签页打开 `sidepanel.html`，读 `sidesloth:input-ready` 相对导航开始的时间 | P95 ≤ 300ms |
| 输入到绘制 | 在输入框里以 40ms 间隔打 50 个字符，按 interaction 取最大事件时长；空闲、预先写入 500 条和 1000 条消息、一条约 9000 字符的长 Markdown 回答四种 | P95 ≤ 50ms |
| 侧边栏长任务 | 冷启动与打字期间 >50ms 的长任务 | 0 |
| 长会话全部展开后打字 | 预先写入 500 条，点"加载更早"直到全部显示，再按输入到绘制的方法打字 | 只报数，不卡；Solid 2 迁移时不得比基线差超过 20% |
| 读页 | 扩展页里 `executeScript` 注入 `reader.js` 到返回的时间；1 万字中文页和超长 Array 页 | 中文页 P95 ≤ 150ms；读页长任务只报数 |
| 高亮 | 注入 `highlight.js` 到返回的时间，以及期间页面的长任务 | P95 ≤ 50ms，长任务 0 |
| 外发 | 夹具站点以外的请求 | 0 |

`--self-test` 用 `WXT_BENCH_FAULTS=1` 构建到 `apps/extension/.output-faults`：读页前卡 160ms、每次输入卡 70ms
（[bench-faults](../../apps/extension/src/bench-faults.ts)）。输入到绘制、侧边栏长任务、读页三项必须失败。生产构建里
这段代码被常量折叠删掉，`verify-dist` 确认标记串不在产物里。

## 状态与生命周期

结果写到 `bench/results/perf/`（不进仓库），CI 作为 artifact 上传。`--repeat N` 连跑 N 次看离散度。

## 约束与局限

- 面板以普通标签页打开 `sidepanel.html`，它自己就是活动页；授权路径与真实侧栏的打开时间不在这里量。
- 回答流式进行中的输入延迟量不到：生产构建里服务商要用户授权，Playwright 不能应答授权弹窗。用一条已渲染的长 Markdown
  回答代替。
- 一台机器同时只跑一套 bench 或 E2E。CI 用 GitHub 托管的 Linux runner；抖动大到误报时换自托管 runner。

## 内存与残留（只出报告）

`pnpm bench:memory`（[memory.ts](../../bench/report/memory.ts)）每轮在同一夹具页上各启动一次不带、带扩展的 Chromium，
对所有 Chromium 进程求和（Linux 读 `/proc/<pid>/smaps_rollup` 的 PSS，Windows 与 macOS 用私有内存）：空闲增量、读页
加高亮时的峰值增量、开关面板 20 次后的值；页面的 DOM 节点数、事件监听数、`CSS.highlights` 前后对照；扩展渲染进程在
强制 GC 之后的 JS 堆与文档数。进程级内存在关掉页面后不一定回落（渲染进程复用、分配器保留），残留以 GC 后的 JS 堆、
文档数和页面计数为准。不卡 CI，容差提议见计划变更记录。

## 评测（第 1 类任务，不进 CI）

`pnpm eval`（[run.ts](../../bench/eval/run.ts) 经 Vite 的模块运行器加载 [main.ts](../../bench/eval/main.ts)）在 Node 里跑：
happy-dom 读[夹具页](../../bench/fixtures/pages/README.md) → `readPage` → `summarize` / `ask` → 模型。5 个用例在
[cases](../../bench/eval/web-qa/cases)：长中文页总结（首、中、尾要点）、英文技术文档与省略主语的追问、以表格为主的页面、
短新闻的中文单字查询与诱导编造引用的问题、超长多章节页里只在前面或只在后面的答案。

- 真实模型：环境变量 `SIDESLOTH_EVAL_BASE_URL`、`SIDESLOTH_EVAL_API_KEY`、`SIDESLOTH_EVAL_MODEL`（可选
  `SIDESLOTH_EVAL_CHEAP_MODEL`），或只设 `OPENAI_API_KEY`、`DEEPSEEK_API_KEY` 用其默认地址。`--record` 把回答存进
  `web-qa/replays/`。key 只从环境变量读，不写进报告和日志。
- 回放：没有 key 时，有录制的回答就回放录制的，否则用一个按要点引用相应段落的脚本模型。回放只检查读页、检索、提示、
  引用改写这条流程，不计质量。
- 自动检查：要点关键词在回答里、被引用的段落包含要点、引用编号都在 `sources` 里、无效引用数、诱导编造时无效引用为 0。
  每次调用记模型、结束原因、用量、首 token 与总耗时；主指标是所有尝试的总 token 除以成功数。
- 全局 `fetch` 在评测期间被换成拒绝并记录的版本，模型客户端用只放行服务商 origin 的 fetch；任何意外目的地让评测失败。
- 模型客户端的 fetch 用替换全局 `fetch` 之前保存的原始版本（2026-12-20 前误用了替换后的版本，真实模式的请求全被拒绝）。
- 报告写到 [eval/reports](../../bench/eval/reports)（进仓库），人工结论一栏由检视者填。

真实模型结果（2026-12-20，DashScope 的 OpenAI 兼容接口，`deepseek-v4.1-flash-1214`，便宜层也用主模型，
[报告](../../bench/eval/reports/2026-12-20-real.md)）：8 轮通过 7 轮，每次成功约 7301 token，意外请求 0；回答录进
[replays](../../bench/eval/web-qa/replays)，回放复现同样的 7/8。唯一失败的是长中文页总结：模型以 `reasoning_content`
输出思考，服务商把它计入 `max_tokens`，1500 token 的回答预算被思考耗掉，回答在写到后半篇之前截断（结束原因 `length`）；
同一请求再跑一次，1500 token 全是思考、正文为 0。网关只取正文增量，看不到思考。是否为思考型模型调整网关，见
[M0 评测计划](../plans/2026-12-20-m0-eval-and-fixes.md#未决问题)，产品代码未改。

## 验证

`pnpm bench` 自身就是检查；`--self-test` 证明它会报错。读页与提取器的对比另见
`node bench/extract-compare/run.ts`（[页面读取](page-reading.md#验证)）。
