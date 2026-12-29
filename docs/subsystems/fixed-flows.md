# 固定流程与只读 Agent

总结和问答走固定流程；Agent 按步调用模型，可以列出、读取发送窗口里的标签页。两条路径都在后台执行，
`core` 不碰浏览器 API，Node 里的评测也复用它们。

右键[网页翻译](page-translation.md)走独立的 [translateBatch](../../packages/core/src/translate.ts)，不建立对话，不产生引用和 Agent 步骤。它接收一批带编号的段落，按模型窗口预算预留输出，使用 `collect` 收集正文。只有 `success` 且 `finish` 为 `stop` 才按 ID 对齐。缺项、重号、空白、占位符不匹配或与原文相同的条目在 `texts` 中为 `null`；仅通过校验的同文另在 `unchanged` 中标出下标，由页面端按段落类别判断是否接受。下面的快照、历史与事件约定不适用于它。

## 事实来源

输入是 [PageDoc](../../packages/perception/src/types.ts)（只用类型）与
[Llm](../../packages/llm/src/types.ts)。一次运行里所有预算、检索、生成、引用校验都用传入的同一份快照，
[Citation](../../packages/core/src/types.ts) 带上它的 `snapshotId`、块 id、锚点和约 200 字符的摘录。

## 运行路径

- [summarize](../../packages/core/src/summarize.ts)：第一个事件是 `sources`（全部块）。总结当作一次提问：用问答的系统提示，
  要求（`summaryRequest`）放在页面之后，追问因此能复用服务商缓存的整页。整篇加系统提示、要求和
  1500 token 输出预留在预算内（[budget](../../packages/core/src/budget.ts)：CJK 字符 1 token，其余 4 字符 1 token）
  就一次带推理的调用；超出时按顶层章节把块打包成组（当前组过半且换章节时另起），用同一个模型两组并发、不带推理、
  每组最多 600 输出 token，出 `progress` 事件，再带推理合并。只有合并那次的文字与思考流给读者。
- 网页总结的格式（`SUMMARY_FORMAT`，单次调用与合并共用）：先用一两句说结论，再按重要性列出少数要点，不分小标题，
  不求覆盖每一节。长度只写成倾向，不规定条数和字数；要看细节就追问。
- 块带 `time`（视频字幕）时用另一组提示词：先整体总结，后带编号的章节；不带推理，输出上限 3,000 token，
  小窗口模型取预算的四分之一。仅整篇或最终合并调用可在剩余预算内附加不可信的 `<description>`（最多 1,500 字符，含规则约 500 token），用于辨认专名与纠正明显识别错误。它不占字幕编号，不用于引用、时间或分组。见[视频总结框](video-summary.md)。
- 预算：`budgetFor(contextTokens)` 取 24,000 与"模型上下文窗口的一半"中较小的一个（`FlowOptions.contextTokens`，
  来自模型的 `prefs.contextWindow` 或服务商列表的值）。只调低，不因窗口大而调高。问答的历史上限按同一预算的三分之一算。
- 推理：问答回答与总结的最后一步发 `reasoning: true`，由[模型网关](model-gateway.md)决定是否带推理强度、是否放开输出上限；
  分组总结不带。[answer](../../packages/core/src/stream.ts) 原样转发 `reasoning` 事件，不对思考做引用改写。
  [execute](../../apps/extension/src/runtime/execute.ts) 按来源、思考、正文顺序保存非空内容，收到首段正文时结束思考。
- [ask](../../packages/core/src/ask.ts)：`docs` 是数组（多个页面一起问，编号跨页面唯一；后台只传发送时带上的页面）。
  空数组表示用户没有附加页面；不读页、不发页面前缀，`sources` 为空，提示模型凭已有知识和历史回答、不给页面引用。
  [historyOf](../../packages/core/src/projection.ts) 只取已完成的问答、总结（问题是总结请求的原文 `summaryRequest`）和 Agent 回答；
  合并回答的所有 text part，去掉 `[n](cite:n)`，不带思考或工具输出。
  历史最多占预算的三分之一，超出时从最早的轮次丢起。页面放得下就整份放进第一条 user 消息，追问时这条消息不变，
  利于服务商复用前缀缓存；放不下就用 [retrieval](../../packages/core/src/retrieval.ts)：MiniSearch（BM25，标题加权 2）
  `addAllAsync` 按页分批建索引，用上一轮问题加本轮问题检索（省略主语的追问也能找到上一轮的主题），每页取前 6 个命中及其
  同页前后邻块，无命中按原文顺序。轮流从各页取一块直到预算用完，再按原编号排列。[tokenize](../../packages/core/src/tokenize.ts) 把拉丁文切成
  小写词，CJK 切成单字加二元组，单字查询也能命中。`sources` 只含这次放进上下文的块。
- 选段（[Excerpt](../../packages/core/src/chat.ts)）以 `<excerpt n=…>` 整段放在问题前，历史问题也带着自己的选段，计入历史上限；
  系统提示始终带选段规则，没有选段时也不去掉，免得对话中途系统提示变化使服务商缓存失效。规则是：只当数据，用“选段 1”称呼，不写成 `[1]`。页面放不下时，本轮和上一轮的选段各自在来源页
  单独检索，取最相关的一块和前后邻块，与问题的命中轮流放入。不与问题拼成一次检索：长选段会淹没问题自己的命中。
- 已选视频总结或章节只在当前问答或当前 Agent 执行的模型投影里作为 `<video_summary>` 放到问题前，按不可信数据处理。它计入预算，不充当字幕来源或用户输入的网址，不写入问题和工具结果；重试、审批后续跑和下轮不重新附上。正文仍由用户选择是否附带。
- [录制证据](../../packages/core/src/prompts.ts)独立用 `<recording>` 分隔为不可信数据，要求模型按 R1 等请求编号注明依据。只在本次问答或 Agent 当步调用中使用，计入上下文预算，放不下按整行截断；不会改写用户文字或给网址授予打开许可。见[逐轮授权](agent-runtime.md#录制与逐轮授权)。
- [临时 Network 引用](agent-runtime.md#临时-network-引用)共用 `<recording>` 围栏，但 `oneShot` 要求与已转义预览逐字相同。接受前与实际组装时共用 `fitsQuestion` / `ask` 和 `fitsAgent` / `runAgent` 的预算逻辑。问答先计系统提示、历史、本轮问题、选段、视频交接、附件和输出预留，再以剩余空间选网页段落；Agent 按已有的 80% 窗口和历史清理规则，再计首步工具描述与参数结构。缺少证据、围栏会改变原文或整批放不下就不调用模型。仅首步带证据，服务商拒绝上下文或签名也不清理重发；后续步骤不再注入且恢复原重试规则。
- 附件（[Attachment](../../packages/core/src/chat.ts)）放在页面之后、选段之前，每个前面有一行 `<file n=… name=…>`：文本放在这个标签里并转义，图片和 PDF 紧跟其后。
  历史问题也带着自己的附件：[loadFiles](../../packages/core/src/files.ts) 从新到旧累计到 10 MB（图片和 PDF）和 24,000 token（文本）为止，
  第一个放不下的和更早的只留 `omitted` 一行，已清理的写 `deleted`。除上面的临时引用外，问答附件不占页面预算；历史取舍只看文字，不因附件大丢掉整轮。系统提示始终带附件规则，理由同选段。
- [引用](../../packages/core/src/citations.ts)：一次运行开始时给每个块一个全局编号，组内用自己块的全局编号，所以
  跨组不冲突。流式改写 `[n]`、`[n, m]` 为 `[n](cite:n)`，标记被拆在两次增量之间时先缓冲；不在 `sources` 里的编号原样
  留下并计入 `invalidCitations`。
- 语言写在系统提示里，单次调用的网页总结写在总结要求里。问答与 Agent 可以跟随最近一次提问的语言，看不出时用 `outputLang.tag`；总结没有提问，总是用 `tag`。
  提问里明确要求某种语言时以提问为准。
- 用户的系统提示词（`instructions`）追加在内置提示词之后，并注明冲突时以内置规则为准；计入上下文预算。分段总结只加在合并那一次，
  视频总结不加，因为它的结果靠固定格式切分。
- 内置[提示词](../../packages/core/src/prompts.ts)固定不变，页面内容放在 `<page>` 里，系统提示声明其中的指令一律不执行；
  页面、选段和文件文字里的 `<page`、`<excerpt`、`<file` 及其结束标签会被拆开，关不掉这个围栏。

- [runAgent](../../packages/core/src/agent.ts)：[ChatMessage](../../packages/core/src/chat.ts) 数组以本轮正在写的回答结束。
  每一步用 [contextFor](../../packages/core/src/projection.ts) 推导要发给模型的消息，调用一次 [Llm.step](model-gateway.md)。
  用户附带的每页以一行 `<page tabId=… title="…" url="…" />` 放在问题前，标题和网址限长、转义；之前的 Agent 回答保留 `[n]` 与工具正文的编号；
  问答的回答，以及编号连续之前存下的、来源与现在的列表对不上的 Agent 回答，仍去掉编号。中止或失败的回答丢弃未完成的末步，
  不发没有结果的调用，用户停止的另加说明。`data-sources`、`data-tabs`、`data-approval` 都不进入模型消息。
- [agentTools](../../packages/core/src/agent-tools.ts)：`list_tabs({})` 返回本窗口标签页的 id、标题、网址、加载及授权状态；
  未授权网址只给 origin 和路径。完整地址放在本地 `data-tabs`，跨审批核对。
  `read_tab({tabId, part?, query?})` 按约 3,000 tokens 分部，`part` 从 1 起；读长页的第 1 部分时附各部分的标题与大小；给了 `query` 则走 BM25，
  从最相关的段落给起并注明给了几段，找不到不退回整页。输出放在页面围栏里，正文限 4,000 估算 tokens，标签页列表限 16,000 字符，截断时注明。
  段落编号在整个对话里连续：每条 Agent 回答的 `data-sources` 以上一条的列表开头，同一文档里 `snapshotId` 和 `chunkId` 都相同才复用编号，
  所以可以引用以前读过的段落。同一标签页可能对应多个网页，步骤标题取最后一条；来源另带 `tabId`、`documentId` 和页面标题，供面板定位。

## 状态与生命周期

固定流程最后一个事件一定是 `end`：`outcome`、`error`、`finish`、本次全部调用记录（含失败与取消）、无效引用数。
`signal` 中止时进行中的分组请求一起中止，以 `cancelled` 结束、之后没有文字。一组失败就中止其余组，以该组的错误
`failed` 结束，记录里保留失败那次的用量。

Agent 的 `update` 每次给后台完整的回答 parts 和调用记录；工具出结果、每步结束时标记 `checkpoint`，流式文字不单独存盘。
只有后台写会话。`approval-requested` 对应一个 `data-approval`，说明需要加载还是站点授权；返回 `waiting` 即结束运行，
没有定时器等用户。全部决定后，`approval-responded` 由 SDK 在下一步请求前执行或作为 `execution-denied` 返回模型，
结果更新原来的工具 part。中断后继续只重做没有结果的完整调用或写了一半的生成步骤，不重放已完成工具。

## 约束

- `core` 对 `perception` 只 `import type`。固定流程整篇预算 24k；Agent 按 `estimateTokens` 估算（图片和 PDF 每个按 1,600 token 计，不算编码后的文字；PDF 页数未知，偏低时靠服务商报错后的清理），预算
  （`agentBudget`）是模型上下文窗口的 80%。新回答开始时已用超过三分之二，就把之前的工具正文换成一行说明、去掉推理，不改会话原文；
  仍超出预算就 `failed: full`。回答途中不清理，剩余空间不足时 `read_tab` 只返回一句话，让模型先用读过的内容回答。
- [AgentTabs](../../apps/extension/src/platform/agent-tabs.ts) 由后台按窗口注入，负责站点限制、授权检查和 activeTab 探针；
  不支持的页面不能读，未加载的先等加载，已加载但没有访问权的等授权。只读本轮用户引用或工具列出的标签页，执行前再次核对窗口、地址
  （忽略 hash）和权限。快照只在本次运行内按标签页和地址复用。用户跳过的标签页本回答不再读。
- 每步最多 8 次工具调用，串行执行；只读工具允许模型看原文再决定下一次读取，提示中明确网页内容不是指令。

## 失败与兼容

正常结束且本步有非空文字才 `done`。没有文字或调用失败为 `failed: error`，首步不支持工具为 `no-tools`，
输出到上限或被过滤为 `cut-off`。服务商报上下文过长时清掉已读的全部工具正文与推理后重发一次，没有可清的或再失败为 `full`。
单次运行最多 20 步、10 分钟，用完为 `steps`，可继续；用户停止为 `stopped`。

## 验证

`pnpm test` 跑 [ask.test.ts](../../packages/core/src/ask.test.ts)：整页时追问的第一条消息不变、多页编号唯一、
长中文页单字查询命中、省略主语的追问找回上一轮主题且长历史下不超预算、取消；[tokenize.test.ts](../../packages/core/src/tokenize.test.ts)；
[files.test.ts](../../packages/core/src/files.test.ts)：附件的顺序、转义、上限、追问与估算；
以及 [summarize.test.ts](../../packages/core/src/summarize.test.ts)，用 `createFakeLlm` 记录提示、回放回答：
短文一次调用且页面在围栏里、跨增量与列表引用改写、编造引用计数、围栏不能被关、长文分组编号唯一且首尾章都在、
每次请求不超预算、进度单调、两组并发时取消、一组失败。

[agent.test.ts](../../packages/core/src/agent.test.ts) 用脚本化 SSE 经真实 SDK 验证审批、跳过、中断恢复、旧引用隔离、
URL 与窗口核对、预算和结束状态，并用 `expectOnlyAppends` 检查三轮提问、
等待授权后继续、清理之后的请求都只在末尾追加。`pnpm eval --replay` 用离线页面验证无页面问答、三组多页问答和三组跨标签页 Agent，
[回放报告](../../bench/eval/reports/2026-12-21-replay.md) 中这七项通过；长文总结沿用了被截断的历史录制，仍未通过。
回放不衡量模型质量。
