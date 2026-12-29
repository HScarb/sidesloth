# 性能 bench

`pnpm bench` 用生产构建量性能，只有流式回答的输入场景使用允许访问本机假服务商的 E2E 构建。任一门槛不达标就失败；另用故障构建确认 bench 能抓到人为加入的卡顿。
门槛来自[代码规范](../code-standards.md#性能门槛)与 M0 计划 §6.3，写在 [gates](../../bench/gates.ts)，放宽要 owner 同意并记进计划。

## 事实来源

[run.ts](../../bench/perf/run.ts) 用 [launch](../../bench/lib/launch.ts) 以全新临时配置把
`apps/extension/.output/chrome-mv3` 装进 Playwright Chromium；流式场景用 `pnpm build:e2e` 单独构建的 `chrome-mv3-e2e` 和另一份临时配置。夹具页由路由在本机返回，除流式场景的本机服务商接口外，其他网络请求一律拦下并计为失败。

[seed](../../bench/lib/seed.ts) 在打开面板前写入 IndexedDB v4 的 `conversations` 表和 `list` 索引，单段会话还会写入 `storage.session` 的 `panel:conversation:<windowId>`。回放检查实际渲染的消息数量与末尾问题，避免 500 / 1000 条消息测成空白面板。Agent 夹具每条回答有三次 `read_tab`，每次保留 16,000 字中文正文，取自本地长文夹具。

[metrics](../../bench/lib/metrics.ts) 在页面里注册长任务和 Event Timing 观察器（`durationThreshold: 16`，默认的 104ms
会漏掉 50 到 104ms 的输入）。低于 16ms 的交互不会上报，所以 metrics 另外在页面里数实际到达的输入（按 `input` 事件数字符：Playwright 输入中文时不产生按键事件）与点击：
字符全部到达但没有上报时记为 16ms（都比阈值快），没有全部到达时记为"未测得"（NaN），该项门槛失败。
键盘与点击分开报数，门槛仍按两者合在一起的 P95。输入每个场景打 50 字，按交互取 P95。冷启动、后台、历史与注入计时默认预热 3 次、采样 30 次，报中位数与 P95。

## 运行路径

| 场景 | 怎么量 | 门槛 |
| --- | --- | --- |
| 冷启动到可输入 | 新标签页打开 `sidepanel.html`，读 `sidesloth:input-ready` 相对导航开始的时间 | P95 ≤ 300ms |
| 输入到绘制 | 在输入框里以 40ms 间隔打 50 个字符，按 interaction 取最大事件时长；空闲、预先写入 500 条和 1000 条消息、一条约 9000 字符的长 Markdown 回答四种 | P95 ≤ 64ms |
| 流式输入到绘制 | 后台订阅流式回答时打字；重载面板接回同一回答，展开工具结果后再打字 | 两种场景均 P95 ≤ 64ms |
| 侧边栏长任务 | 冷启动与打字期间 >50ms 的长任务，含流式场景重连和展开正文 | 合计 ≤ 5 |
| 冷后台打开侧栏 | CDP 停掉扩展后台并核对目标已消失，计 `Extensions.triggerAction` 发出到真实侧栏的 `sidesloth:input-ready` | 只报数 |
| 首命令、打开历史 | 写入 300 段 Agent 会话后，每次先停后台；量 `running` 首次发送到成功回复，以及点击历史到出现最新会话行的时间和长任务 | 只报数 |
| 打开 Agent 会话 | 50 条消息、25 条回答，共 75 个完整工具结果；从导航开始分别量到可输入和显示最近 50 条，并记长任务 | 只报数 |
| 长会话全部展开后打字 | 预先写入 500 条，点"加载更早"直到全部显示，再按输入到绘制的方法打字 | 只报数，不卡；Solid 2 迁移时不得比基线差超过 20% |
| 读页 | 扩展页里 `executeScript` 注入 `reader.js` 到返回的时间；1 万字中文页和超长 Array 页 | 中文页 P95 ≤ 150ms；读页长任务只报数 |
| 导出正文 | 在同一万字中文夹具上单独注入 `article.js`，确认成功取得正文，计至返回快照，不含保存和下载 | 同一读页门槛 P95 ≤ 150ms；长任务另报 |
| 高亮 | 注入 `highlight.js` 到返回的时间，以及期间页面的长任务 | P95 ≤ 50ms，长任务 0 |
| 翻译脚本 | 在 Array 页用 `executeScript` 注入 `translate.js` 到返回的时间；只注册，不点菜单、不请求模型 | P95 < 50ms，长任务 0 |
| 添加照片 | 从磁盘选一张 4000 × 3000 的 JPEG，到缩略图出现，5 次；侧边栏在此期间的长任务 | 长任务 0；时间只报数 |
| 视频总结框 | 本地 YouTube 替身页，总结已在缓存里；从导航到框里出现要点的时间，以及期间页面的长任务 | 长任务 0；时间只报数 |
| 外发 | 夹具站点和本次流式测试接口以外的请求 | 0 |

`--self-test` 用 `WXT_BENCH_FAULTS=1` 构建到 `apps/extension/.output-faults`：读页前卡 160ms、每次输入卡 70ms
（[bench-faults](../../apps/extension/src/bench-faults.ts)）。输入到绘制、侧边栏长任务、读页三项必须失败。生产构建里
这段代码被常量折叠删掉，`verify-dist` 确认标记串不在产物里。

## 状态与生命周期

[runtime](../../bench/perf/runtime.ts) 每次点击图标后从同源扩展页读取真实侧栏的时间标记，关闭后等该视图消失再测下一次。其他场景直接用标签页打开 `sidepanel.html`。历史场景在页面内对实际 `runtime.sendMessage` 到回调计时，不另发探测消息。

[streaming](../../bench/perf/stream.ts) 只在本机随机端口提供 OpenAI 兼容 SSE，持续分片发送长 Markdown；开始前写入 `providers` 与 `model-choice`，否则面板读到"还没有选择模型"，场景会空过。点击发送后由后台请求，面板接收快照和补丁。重载后等工具正文与原文逐字相符再打字；两次打字前后都检查回答确实增长，且只有一次模型请求。测完点停止、关闭浏览器、关闭本机服务并撤销发送定时器。

[DevTools Network 归属实验](../../bench/perf/devtools-network.ts)：有桌面时依次跑 `node bench/perf/devtools-network.ts chrome` 和 `node bench/perf/devtools-network.ts msedge`。只在临时配置加载独立测试扩展，不加载生产包。用同源顶层、重载前的文档与 iframe 请求相同地址，检查 `getHAR` 的字段和分组，并分别采样大日志读取和合成数据的端口传递。`BLOCKED` 表示复现了无法区分的样本，不是功能验收通过；不计入 `pnpm bench`。

[录制专项](../../bench/recording.ts)：生产构建后另跑 `node bench/recording.ts`。用临时配置直接启动，开关真实侧栏 20 次，检查网络监听和意外归档；分别对未录制、手动、关栏后的 Agent 测大响应、慢读取和并发，记录整个浏览器的采样峰值和长任务。采样值是峰值下界，不代替 `pnpm bench` 的性能门槛。

[翻译专项](../../bench/perf/translation.ts)：`pnpm build:e2e` 后另跑 `node bench/perf/translation.ts`。用本机 SSE 服务商测 192 段英文正文和密集导航、筛选、链接卡片两种页面。并发 2 和 32 下分别向后台派发右键菜单事件，每页开关 20 轮。首轮按位置核对覆盖，按去重原文核对发送量；其后须全部命中页内缓存。每次关闭核对原文和页面结构、隔离世界中尚未断开的观察器和端口；结束时检查无宿主、在途请求或网页长任务。输出首轮耗时、缓存开启与还原 P95、峰值端口和服务商并发数（HTTP/1.1 连接数可能低于设定并发）。不计入生产注入时间。

`pnpm bench` 结果写到 `bench/results/perf/`（不进仓库），CI 作为 artifact 上传。`--repeat N` 连跑 N 次看离散度。

## 约束

- 图标计时包括 CDP 调度和后台冷启动，不包含人手操作及授权弹窗。测试构建与生产包的主机权限一致。
- 一台机器同时只跑一套 bench 或 E2E。CI 用 GitHub 托管的 Linux runner；抖动大到误报时换自托管 runner。

## 内存与残留（只出报告）

`pnpm bench:memory`（[memory.ts](../../bench/report/memory.ts)）每轮在同一夹具页上各启动一次不带、带扩展的 Chromium，
对所有 Chromium 进程求和（Linux 读 `/proc/<pid>/smaps_rollup` 的 PSS，Windows 用私有内存，macOS 用 RSS）：空闲增量、读页
加高亮时的峰值增量、开关面板 20 次后的值；页面的 DOM 节点数、事件监听数、`CSS.highlights` 前后对照；扩展渲染进程在
强制 GC 之后的 JS 堆与文档数。进程级内存在关掉页面后不一定回落（渲染进程复用、分配器保留），残留以 GC 后的 JS 堆、
文档数和页面计数为准。高亮通过 `tabs.connect` 连接 `highlight.js` 注入返回的 `documentId`，收到 `shown` 才计入采样；关闭面板断开端口后再看残留。

残留测完后另报 `chats`，不把大批造数开销混进开关面板的增量：

- `indexedDB300MB`：写入 300 段会话、每段两条 Agent 回答后，取 `navigator.storage.estimate()` 的 `usageDetails.indexedDB`，不是 JSON 字符数。
- `mixed1000`：问答与 Agent 各 250 轮，最后一轮处于等待授权状态。打开计到最近 50 条已显示；点停止触发后台读取、校验和保存整条记录，计到成功回复并核对面板变成已停止，不请求模型。两阶段分别采样 Chromium 进程总内存，报告峰值及相对该阶段开始前的增量。采样峰值是下界，可能漏掉短暂尖峰，尤其是进程枚举较慢的 Windows。

报告写到 `bench/results/memory/`，不进 CI。

## 失败与兼容

冷启动、历史和大会话的新指标还没设数值门槛；测量前提不成立（如后台未停、未恢复目标会话、流式回答没有增长、工具正文不完整）仍会失败。故障自检只针对原有生产构建的三个故障点，不重复启动假服务商。内存报告使用 Chromium 的存储估算扩展字段，读不到 IndexedDB 占用就报错，不记成 0。

## 评测（总结、问答与跨标签页 Agent，不进 CI）

`pnpm eval`（[run.ts](../../bench/eval/run.ts) 经 Vite 的模块运行器加载 [main.ts](../../bench/eval/main.ts)）在 Node 里跑，[cases](../../bench/eval/web-qa/cases) 有 14 个用例：

- 5 个单页用例通过 happy-dom 和 `readPage` 读[夹具页](../../bench/fixtures/pages/README.md)，再走 `summarize` / `ask`：长中文页总结、英文技术文档与省略主语的追问、表格页、短新闻与诱导编造引用的问题、超长多章节页。
- 1 个不带页面的问答用例传空文档列表，检查回答要点，并要求没有引用和来源。
- 3 个多页问答用例直接将两至三份快照交给 `ask`，覆盖中文长短文、两篇 MDN 和跨语言表格问题。多页用例按夹具顺序逐页检查各自的要点与来源。
- 3 个跨标签页用例由 [evaluateAgent](../../bench/eval/agent.ts) 把两份夹具当成已加载、已授权的标签页，运行 `runAgent`。每个要点应由对应标签页的引文支持；检查 `snapshotId` 和 `chunkId`，不能只按不同页面可能重号的段落编号匹配。
- 2 个追问用例：总结后再问；Agent 第二问引用第一问读过的段落。它们看重复的内容有没有按缓存价计费。

- 真实模型：环境变量 `SIDESLOTH_EVAL_BASE_URL`、`SIDESLOTH_EVAL_API_KEY`、`SIDESLOTH_EVAL_MODEL`（可选
  `SIDESLOTH_EVAL_CHEAP_MODEL`），或只设 `OPENAI_API_KEY`、`DEEPSEEK_API_KEY` 用其默认地址。`--record` 只把总结和问答存进
  `web-qa/replays/`。key 只从环境变量读，不写进报告和日志。
- 回放：没有 key 时，总结与问答优先用录制的回答，没有录制就按要点生成回答。Agent 用 [tabReplay](../../bench/eval/agent.ts) 模拟服务商依次发出 `list_tabs`、`read_tab` 和引用回答的 SSE，模型网关、工具和循环用真实实现。回放检查流程，不计模型质量。
- 自动检查：要点关键词在回答里、被引用的段落包含要点、引用编号都在 `sources` 里、无效引用数、诱导编造时无效引用为 0。
  每次调用记模型、结束原因、用量、首 token 与总耗时；主指标是所有尝试的总 token 除以成功数。
  输入另分原价与缓存价两列，服务商没有返回缓存数据时为 `n/a`。
- 全局 `fetch` 在评测期间被换成拒绝并记录的版本，模型客户端用只放行服务商 origin 的 fetch；任何意外目的地让评测失败。
- 模型客户端的 fetch 用替换全局 `fetch` 之前保存的原始版本（2026-12-20 前误用了替换后的版本，真实模式的请求全被拒绝）。
- 报告写到 [eval/reports](../../bench/eval/reports)（进仓库），人工结论一栏由检视者填。

真实模型结果（2026-12-20，DashScope 的 OpenAI 兼容接口，`deepseek-v4.1-flash-1214`，便宜层也用主模型，
[报告](../../bench/eval/reports/2026-12-20-real.md)）：8 轮通过 7 轮，每次成功约 7301 token，意外请求 0；回答录进
[replays](../../bench/eval/web-qa/replays)，回放复现同样的 7/8。唯一失败的是长中文页总结：模型以 `reasoning_content`
输出思考，服务商把它计入 `max_tokens`，1500 token 的回答预算被思考耗掉，回答在写到后半篇之前截断（结束原因 `length`）；
同一请求再跑一次，1500 token 全是思考、正文为 0。当时网关只取正文增量，看不到思考。现在的推理增量与输出上限见[模型网关](model-gateway.md)。当时的记录见
[M0 评测计划](../plans/2026-12-20-m0-eval-and-fixes.md#未决问题)。

## 验证

`pnpm bench` 自身就是检查；`--self-test` 证明它会报错。读页与提取器的对比另见
`node bench/extract-compare/run.ts`（[页面读取](page-reading.md#验证)）。
