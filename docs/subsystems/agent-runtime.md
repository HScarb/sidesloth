# 后台对话与 Agent

总结、问答和 Agent 在 MV3 Service Worker 执行。切换标签页、离开当前对话或关掉面板只会停止显示，
不会取消任务。面板窗口选择、界面与浏览器授权见[侧边栏](sidepanel-chat.md)。

## 事实来源

- [chat.ts](../../packages/core/src/chat.ts) 的 `ChatMessage` 是带本地 metadata 和 data parts 的 AI SDK UIMessage。
  [chat-schema](../../apps/extension/src/platform/chat-schema.ts) 只接受实际使用的消息、工具与状态，面板不加载 AI SDK 来校验。
- [createChatStore](../../apps/extension/src/platform/chat-store.ts) 用 IndexedDB `sidesloth` v4。`conversations` 每个 UUID 一条，
  数组顺序就是对话顺序。首问（或总结标题）与所带页面确定标题和网站。对话只有后台写，空对话不建记录。每条记录自己的 `version` 是 2，和数据库版本无关。
  `list` 复合索引按更新时间、状态、标题、网站排列；历史、淘汰和启动检查只遍历键，最多保留最近 300 段。
- 附件：消息里的 `data-file` 只有说明，内容是同名 id 的 Blob，在 v3 新增的 `attachments` 里，面板在发送前写入。随对话删除、淘汰、清空一起删；
  合计超过 300 MB 从最早的删起；后台启动后第一次使用时清掉没有对话对应且超过 1 小时的，留出时间给正在发送的消息。
- [createRuntime](../../apps/extension/src/runtime/runtime.ts) 的运行表只保存还在执行的任务；分组进度和未提交的流式文字不持久化。
  每次开始或继续换 `runId`。一个会话至多一个运行，全局最多三个。等待审批不占名额。

## 运行路径

[后台入口](../../apps/extension/entrypoints/background.ts) 只接受本扩展 `sidepanel.html` 的[命令与订阅](../../apps/extension/src/platform/protocol.ts)。
设置页仅可发 `clear` 和 `clear-recordings`。同一会话的命令和检查点排在同一条 Promise 链，模型请求本身不占队列。普通 `send` 先停旧运行，保存用户消息与空回答才回执。临时 Network 引用则拒绝占用中的会话。
`stop` 核对回答和运行号；`decide` 核对回答和仍在等待的审批号；`resume` 只能继续中断或步数、时长耗尽的末条回答。
过期操作不改变对话。`delete` 先终止运行，`clear` 等待各会话已排队的写入，再终止全部运行、清库和各窗口的选择。
每次写入完成后通过 `sidesloth-chats` 广播变更，不在广播里传正文。

- [execute](../../apps/extension/src/runtime/execute.ts) 将[固定流程](fixed-flows.md)的来源、进度、文字与结束事件转成回答。
  发送命令和 IndexedDB 共用 `messageSchema`：一段文字、零至五个有序 `data-page` 和零至十个 `data-excerpt`（选段）和零至五个 `data-file`，外加至多一个 `data-recording` 引用；总结恰好一页、不带选段和附件。旧单页消息无需迁移。
  问答并行读页，重新生成时仍按原标签页和网址（忽略片段）复核，关闭、移动或导航后不读替代页面。
  部分失败时用成功的页面回答，`turn.skippedPages` 保存失败页编号、标题和原因；全部失败且没有选段和附件才返回 `pageError`，不调用模型；有就只凭它们回答。
  附件由 [loadFiles](../../packages/core/src/files.ts) 从新到旧读到上限，见[固定流程](fixed-flows.md)；已知模型读不了的跳过。
- [runAgent](../../packages/core/src/agent.ts) 每步通过[网关](model-gateway.md)发出一次模型请求。模型这一步写完后，由
  [agentTools](../../packages/core/src/agent-tools.ts) 的 `settle` 按顺序逐个执行调用，每个结果存一次盘；继续中断的回答时也先走它，再请求模型。
  前面的动作在等用户时，同一步里后面的调用不执行。参数无效的调用保留下来，把哪个参数错了、应该怎么写作为结果发给模型。
  工具有 `list_tabs`、`read_tab`、有引用页时的 `request_recording`，以及[操作网页](page-actions.md)的 `snapshot`、`act`、`open_page`。浏览器操作由
  [createAgentTabs](../../apps/extension/src/platform/agent-tabs.ts) 注入。只列本窗口；未授权网址去掉查询与片段，
  完整列表留本地复核。用户消息中每个引用对应一行 `<page>`，含编号、标题和网址，不预读正文；选段以 `<excerpt>` 附上全文。本轮引用和 `list_tabs` 列出的标签页可用 `read_tab`，
  读页前重查窗口、网址、权限和加载状态。一次运行内复用快照；
  可按部分或 BM25 读取，单次输出最多 4,000 估算 tokens。段落编号在整个对话里连续，按快照和块复用，点击引用见[页面读取](page-reading.md)。
- [投影](../../packages/core/src/projection.ts) 不把本地锚点和审批说明发给模型。之前的 Agent 回答按当时的样子原样发出，每次请求只在末尾追加，
  服务商的前缀缓存才能命中。预算是模型上下文窗口的 80%，窗口未知时按 128,000 算。什么时候清理旧内容见[固定流程](fixed-flows.md#约束)。
  清理时插入本地的 `data-trimmed`：它之前的工具正文与推理都不再发出，`act` 与 `open_page` 保留每一步做没做，只去掉页面内容。位置随会话存盘，重启后的请求相同。
  `toolFailed` 将没有 `<page>` 围栏的 `read_tab` 结果判为失败，仅影响展示，不替换发给模型的工具文字。
- 推理与服务商状态：网关在每一步保留 reasoning part、文字 part 的 `providerMetadata` 与工具 part 的 `callProviderMetadata`
  （Anthropic thinking 块与签名、Gemini thought signature、Responses item id、DeepSeek `reasoning_content`），随回答保存，界面只显示
  非空思考文字。回答元数据的 `source` 记下写它们的服务商 id、模型 ID 与协议。投影对 `source` 与这次调用相同的
  Agent 回答原样传回，包括之前的回合；否则整份去掉，只发文字与工具结果。带着之前回合的推理被服务商以“请求无效”拒绝时
  （Claude 的签名绑定它之前的内容），清理后重发一次。继续或审批后所选模型变了，
  [运行时](../../apps/extension/src/runtime/runtime.ts) 先用 `stripProviderState` 去掉已有的这些内容，再记下新的 `source`。
  压缩不改本机原文。读过的正文与列出的标签页信息随对话留在本机，详见[隐私说明](../privacy.md)。

### 视频交接

`send.video` 仅携带视频绑定和目标服务商标识。[运行时](../../apps/extension/src/runtime/runtime.ts)核验目标与同一文档的缓存版本后才接受，来源加入撤权中止范围。读取附件和网页后，[执行前](../../apps/extension/src/runtime/execute.ts)再次解析原绑定。失效不改用其他总结；持久的用户消息只加 `metadata.video`（视频键、可选章节起点），旧消息无需迁移。后续问题或中断恢复没有本次发送绑定，不重放摘要。

### Markdown 文稿

- `extract` 只接受当前网页，在读取模型配置之前分流。`supplement` 与 `digest` 必须引用同一会话已完成的版本，分别执行[补读](page-reading.md)和[所选章节汇总](../../apps/extension/src/runtime/markdown-model.ts)，不附带其他对话、录制或视频资料。模型接收方包含端点，执行前核验，入库前清空。汇总一次最多 12 节，先检查所有请求的上下文及合计预算，按原文顺序逐节请求。
- [executeMarkdown](../../apps/extension/src/runtime/markdown.ts) 依据标题合并正文块，最多 500 节。文稿保留完整来源供本机定位，导出的来源链接去掉用户信息、查询和片段。节选或汇总在文件内注明。每个结果有独立 ID；[文稿格式](../../apps/extension/src/markdown/document.ts) 封装标题、章节、来源和锚点，重开时校验，旧版本不重新读取网页。
- [finishMarkdown](../../apps/extension/src/runtime/runtime.ts) 在同一 IndexedDB 事务中写入文稿和 `data-markdown` 结果，成功后才发布链接。原件与上传副本在 `attachments` 中分开标识，共用额度和删除规则，无需新表。终止或重启不自动重放。普通执行排除文稿任务回合，仅读本会话的上传副本；用户引用后发送的副本按普通文本附件处理，`markdownId` 用于重开原件。发起这次发送时的接收方只随命令传递，不入库。
- [浏览器测试](../../apps/extension/e2e/markdown.spec.ts)覆盖无模型提取与实际下载、历史重开和删除、旧版引用，以及模拟服务商的补读与按章汇总。

### 临时 Network 引用

- `send.network` 只接受一次性凭据，不接受证据原文。只允许问答和 Agent 新问题，可并用显式附件和视频交接；与 `share`、`capture`、`data-recording`、总结或文稿任务互斥。不能借审批、继续或重试复用。发送者身份来自浏览器，不取消息自报值。原生侧栏可能没有 `sender.documentId`，此时通过[单次证明](../../apps/extension/src/network/panel-proof.ts)把连接与发送绑定到同一个 `WindowClient.id`。后台只给本扩展的 `sidepanel.html` 窗口签发，证明只在内存中有效 5 秒，用过即失效；后台空闲退出后按用户操作重新签发，不持久化。
- [运行时](../../apps/extension/src/runtime/runtime.ts)在会话队列内拒绝正在执行或等待审批的会话，不停止已有回答。用本轮设置和已加载附件预备输入；[消费凭据](../../apps/extension/src/network/serve.ts)核对面板文档、窗口、会话（区分新草稿和已有会话）、页面与接收方。按[固定流程](fixed-flows.md)预检整批预算，再复核服务商、模型、协议和端点。任何一步失败都不写本轮历史，不自动重发。
- 通过后只在执行期间提供一次证据，凭据、证据和端点都不作为消息或附件存档。首个模型调用不重试、不落原始错误和隐藏推理，见[模型网关](model-gateway.md)。之后失败按未完成的回答处理。模型写出的可见回答可能复述请求内容，照常进入历史。

### 录制与逐轮授权

- v4 新增 `recordings`（元数据、来源和列表索引）、`recordingRows`（请求明细）和 `recordingLinks`（会话与所引用录制）。`origin` 为起始来源；非起始来源的行另存规范化 `origin`，旧行缺省沿用起始来源。新行标记 `format: 2`，保留已选原文；无格式标记的旧行只读已有字段。不改列表索引、旧会话格式或附件。完成时一次写入有界的结果；按完成时间淘汰，按紧凑 JSON 的 UTF-8 字节计量，独立预算 100 MiB。删除、淘汰或清空会话只解除关联。`clear-recordings` 先停止录制与相关运行，再清元数据和明细，保留会话文字和引用占位。[存档校验](../../apps/extension/src/recording/archive.ts)对写入、读回的字段和值再次检查。
- 手动引用在用户消息只存 ID；所选行号、接收方绑定仅在本次 `send` 命令上。运行时核对服务商、模型、协议和地址，按 ID 读取并重建[带实际来源的原文预览](../../apps/extension/src/recording/share.ts)（最多 20 条、8,192 字符），交给当次执行。历史附件、用户输入、工具输出均不自动写入这份预览。重试和继续不重新装载。
- [Agent 录制](../../apps/extension/src/runtime/recordings.ts)以会话和回答为单位，回答元数据只额外记 `recordingId`，授权只在本次后台生命周期有效。`request_recording({})` 只能申请本轮首个引用页。整批先剔除夹带的调用。审批通过或预配置发送后，先消费一次性面板提案，重验文档、权限、占用和接收方，再让 [capture](../../apps/extension/src/recording/capture.ts) 就绪。首拒结束本轮，拒绝升级不撤销原选择。启动或恢复失败不执行待处理的调用。
- 与手动录制共用[目标核验](../../apps/extension/src/recording/target.ts)，不按网址关键词或表单特征拒录。录制随原标签页同源、跨源跳转，动作前等待换页核验并严格复验。录制不改变用户原始引用或操作授权；升级和接手按后台当前已核验文档检查，不依赖最初的引用网址。进入审批前如仍在换页，在命令队列外等最新核验，停止和清空仍可执行。
- 等待审批时暂停网络观察、释放当前运行，保留撤权和页面变更保护，暂停期间换文档则终止，不在新页面沿用旧批准。恢复不再刷新，增加段号。每一步实际动作前重验，只有请求起止均在同一步内才标记可能相关。每次模型调用前，`increments()` 只为新增或状态改变的请求提供编号、方法、状态、分段和可能相关的步骤，并附累计条数。不发送录制中的网址、参数、正文或标头。已归档后，用户可按上面的选择与预览流程发送明细。关栏不停止，停止后归档；工作线程中断后没有录制授权，原任务终止，不自动恢复。

## 状态与生命周期

`running` 在工具有结果、步骤结束和最终结束时保存。`approval-requested` 使运行进入 `waiting`；
每个同意或跳过都独立生效，全部处理完才继续。面板在用户点击里申请访问或加载休眠页，后台不弹框。
等待中发新消息或停止，未决调用记为拒绝。停在动作中途的那一步不会从后续请求里消失：由 `closedParts` 按执行记录补上结果。完成为 `done`，停止或撤权为 `stopped`，失败为 `failed`。

回答元数据的可选 `work.activeMs` 只累计截至 `updatedAt` 的执行时间，不计审批等待或后台重启的间隔。
`work.thoughts` 按思考 part 的顺序记录毫秒数，包括空思考；重试丢弃的步骤同时丢弃计时。旧记录没有时长也可读取。

[订阅](../../apps/extension/src/runtime/subscription.ts) 先发带序号的快照，后发同一运行的增量（正文和思考在状态不变时只发后缀，每 50 ms 合并，结束时立即冲刷），
最终写入完成再发 `end`。断开不取消；重连若收到 `idle` 则以库中状态为准。仅运行表非空时每 20 秒调用一次扩展 API 保活。

## 约束

每步最多 8 次工具调用，每次 Agent 运行最多 20 步或 10 分钟。注入和读取上限 15 秒，模型响应头上限 25 秒。
同一个页面操作连续三次得到相同结果就以 `stuck` 结束。撤销站点访问后中止已使用该来源的运行，包括只看过或操作过、没有引用的页面。
工具结果视为不可信数据，不能执行其中指令；没有搜索和直接发请求的工具。

## 失败与兼容

升级按版本逐步进行：未发布的 v1 数据表直接删除，不迁移按网址保存的对话；v2 的对话全部保留。后台重启后，首次命令或订阅先将遗留的 `running` 标为 `interrupted`。
问答原位重跑；Agent 继续时按当前窗口复核，保留已完成工具结果，丢弃未完成的文本步骤。上下文过长、用尽步数、
输出截断、不支持工具、没有输出分别处理，不把未完成的文本记成成功。

## 验证

`pnpm test` 覆盖[后台队列和订阅](../../apps/extension/src/runtime/runtime.test.ts)、[临时凭据、整批预算与错误回显](../../apps/extension/src/runtime/recording.test.ts)、[库升级与校验](../../apps/extension/src/platform/chat-store.test.ts)、
[Agent 投影与审批](../../packages/core/src/agent.test.ts)、[动作的暂停与恢复](../../packages/core/src/act.test.ts)。`pnpm build` 后运行 `pnpm test:e2e`，
[运行时场景](../../apps/extension/e2e/runtime.spec.ts) 用独立的本地假服务商构建。`pnpm eval --replay` 包含跨标签页和无页面的问题。
