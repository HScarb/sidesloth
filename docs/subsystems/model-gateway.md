# 模型网关

把用户配置的服务商和所选模型变成 [Llm](../../packages/llm/src/types.ts)。后台用它跑问答的文字流和 Agent 单步，
[设置页](settings-page.md)用它检测协议、列模型、测试模型和 API Key，Node 里的评测也能用。网关不碰 chrome API，
不编排多步循环，不保存会话。设计见[多个模型服务商计划](../plans/2026-12-21-multi-provider-settings.md)。

## 事实来源

- [settings.ts](../../packages/llm/src/settings.ts) 定义 `chrome.storage.local` 的三个键与它们的 `zod/mini` schema：
  - `providers`（`ProviderSettings`，只由设置页整体写入）：每个服务商有 id、名称、启用、默认协议、各协议的地址
    （provider 包的 `baseURL`）、API Key 列表、请求头、模型列表（每个模型有 `info` 与 `prefs`）。默认协议必须有地址，
    同一服务商内模型 ID 不重复，`prefs.extraBody` 必须是空串或 JSON 对象。
  - `model-choice`（`ModelChoice`）：全局一份的所选模型和每个模型的推理强度，键是 `服务商 id/模型 ID`（在第一个 `/` 处分开）。
  - `provider-status`（`ProviderStatus`）：API Key 与模型的测试结果，读坏了当作没有结果，不影响使用模型。
- [resolveTarget](../../packages/llm/src/settings.ts) 把设置与选择解析为 `Target`（服务商、模型、协议、推理强度）。
  所选服务商或模型不存在、被停用或没启用时返回 `null`（"还没有选择"）。协议取模型的 `prefs.protocol`，是 `auto`
  或那个协议没有地址时取服务商的默认协议。推理能力是"不支持"时推理强度为 `null`。
- 模型事实分三层：服务商列表的 `info` 和用户的 `prefs` 保存在本机；[model-facts](../../apps/extension/src/platform/model-facts.ts) 从扩展资源加载离线索引，按实际协议的地址和原始 ID 补充 `known`，不写回配置。设置页解析当前服务商，侧栏只补启用项，后台只补本次选择。目录不可读时仍能用已有设置。
- [离线生成脚本](../../scripts/model-catalog.mjs) 读取固定版本的 models.dev 快照（来源、用法见[声明](../../scripts/notices/models.dev.md)），保留各服务商记录和跨渠道共识。仅在没有直接记录时用 canonical ID 补齐，档位按整组投票，同服务商的相同档位组只计一次。同族可借用早于或同日发布的档位，纯预算和仅开关不等于有档位。
- [createModelCatalog](../../packages/llm/src/model-catalog.ts) 优先匹配接口主机、路径及完整 ID，再尝试裸 ID、规范拼写、日期和渠道变体。只读目录里的主机名做匹配，不从目录选请求目的地。别名不改变发给服务商的模型 ID，也不会合并不同渠道。
- `modelInfo` 以服务商明确给出的值覆盖目录。用户的非自动设置优先。工具调用还看同协议、同接口的确切测试结果；旧探测可能误把截断当成不支持，与正面声明冲突时不锁 Agent。未知允许尝试。图片、PDF 和推理分别判断，不能从工具能力推断。
- `effortOptions` 和 `effectiveEffort` 为两处选择器和实际请求限定可用档位。默认不指定，关闭是显式请求。无档位、仅预算或仅开关不显示通用档位；没有信息的中转保留手选低、中、高。换模型或协议后不发送已保存但不适用的值，不改写原选择。
- 旧的 `settings` 与 `capabilities` 键在安装或更新时删除，不迁移。

## 运行路径

- [createLlm](../../packages/llm/src/gateway.ts) 同步返回，首次调用只加载[按名称导出的 SDK 接口](../../packages/llm/src/sdk.ts)，不传递各服务商的整个模块对象。设置页按需加载，经典后台脚本由构建器静态合并。四种协议：
  Chat Completions 用 `@ai-sdk/openai-compatible` 的 `chatModel`（`includeUsage: true`）；Responses、Anthropic、Gemini
  只从各包的 `/internal` 引入 `OpenAIResponsesLanguageModel`、`AnthropicMessagesLanguageModel`、`GoogleLanguageModel`，
  不引入带全部工具的工厂函数（后台包体积，见[性能](perf-bench.md)）。从不传字符串模型名（会走 AI SDK 的托管网关）。
- 每个协议的固定选项：Responses 发 `store: false`，模型声明或检测到推理、或设了推理强度时加 `forceReasoning`
  （SDK 只让它认识的模型 ID 推理）；Anthropic 发请求级 `cacheControl: { type: "ephemeral" }`。
- [shapeFetch](../../packages/llm/src/request.ts) 包住调用方注入的 `fetch`，嵌套顺序从外到内是
  SDK → 换 key → 25 秒响应头超时 → 注入的 fetch：
  1. 删掉 SDK 设的鉴权头，按协议与地址设置这把 key 的鉴权头（[authHeaders](../../packages/llm/src/endpoints.ts)）：
     Chat 与 Responses 发 `Authorization: Bearer`；Gemini 发 `x-goog-api-key`；Anthropic 在 `anthropic.com` 下只发
     `x-api-key`，其他站点 `x-api-key` 与 `Bearer` 都发。没有 key 时不发任何鉴权头。
  2. 加服务商的请求头，名字与本次鉴权头相同的跳过。
  3. POST 的 JSON 体与模型的 `extraBody` 在顶层合并，冲突时以 `extraBody` 为准。
  4. 响应是 401、403、429 且还有没试过的启用的 key：取消正文，用下一把 key 发同一个请求。成功的 key 按服务商记在内存里，
     下次从它开始。每次尝试单独计 25 秒。全部失败时以最后一次的响应分类；SDK 的 `maxRetries: 1` 仍在外层。
- [临时 Network 证据](agent-runtime.md#临时-network-引用)所在的 `stream` 或 `step` 单次调用带 `oneShot`。该次 `maxRetries: 0`，`shapeFetch` 不轮换 Key、也不接受第二次发送；不允许 `extraBody` 替换模型、消息、系统提示或工具，也不能开启 `store`。网关不转发推理，错误分类后清空消息正文，防止服务商回显写入调用记录；Agent 仍剔除服务商状态。网络失败不代表服务商没收到。普通录制、后续不带证据的步骤及其他请求沿用原策略。
- 图片和 PDF 作为 `file` part 以 base64 放在用户消息里，由 provider 包换成各协议的字段，不用服务商的文件接口。上传时间算在 25 秒响应头超时之内，
  实测 10 MB 在 6 Mbps 上行时 19 秒完成，4 Mbps 时超时。
- 参数：`temperature`、`topP` 不为空才发送。推理强度只在读者看到的回答上发送（问答回答、总结的最后一步、Agent 每一步，
  即 `StreamRequest.reasoning` 为真或 `step`），一般作为 `streamText` 的 `reasoning`，由 provider 包换成各协议的字段。
- 输出上限（[outputLimit](../../packages/llm/src/gateway.ts)）：Chat、Responses、Gemini 把推理 token 计入上限，
  模型又可能不经要求就推理，所以只对推理能力是"不支持"的模型传上限；探测固定为 16；Anthropic 沿用调用方的上限（SDK 把推理预算加在上限之上）。
  `prefs.maxOutput` 不为空时总取较小的一个。
- DeepSeek V4 系列默认思考，短探测和非推理调用显式关思考（始终推理的除外）。Chat 用 `thinking` 和 `reasoning_effort`，Messages 用 `thinking` 和 `output_config.effort`，Responses 用 `reasoning.effort`。模型的 `extraBody` 优先。
- `stream` 读 SDK 的 `result.stream`，将非空 `text-delta` 作为文字增量发出。仅在 `reasoning: true` 时把非空
  `reasoning-delta` 作为独立的 `reasoning` 事件转出。`firstTokenMs` 仍计到第一个正文 token，不计思考。
- `step` 接收 `system`、`ModelMessage[]`、工具定义、`repairInput` 和 `signal`，`isStepCount(1)` 限制为一步。
  工具只有 schema、没有执行函数：网关校验参数后把调用交回，由 [Agent 循环](agent-runtime.md)执行。不合 schema 的参数先交给 `repairInput` 修写法，
  修不好的以 `output-error` 交回，不丢掉。`toUIMessageStream` 发送推理（`sendReasoning: true`），快照里保留 reasoning part、文字与工具 part
  上的服务商元数据（Anthropic 签名、Gemini thought signature、Responses item id），由 [Agent 循环](agent-runtime.md)决定是否回传。
- DeepSeek 要求带工具的请求传回之前每次工具调用的 `reasoning_content`，缺了返回 400（其文档，尚未实测）。历史里已没有推理时，
  网关对 Chat 协议上会思考的 DeepSeek 模型补空字符串。
- `CallRecord.model` 记"服务商名 / 模型 ID"，不再有 `tier`（旧记录里的 `tier` 仍能读出）。

## 检测、列模型与测试

- [deriveEndpoint](../../packages/llm/src/endpoints.ts)（移植自 magpie 的 `DetectBase`）从用户填的一个地址推出各协议的 baseURL：
  去掉粘贴进来的完整端点；Chat 与 Responses 只给裸域名补 `/v1`；Anthropic 是"去掉末尾 `/v1` 的根 + `/v1`"；
  Gemini 把正好是 `/v1` 的路径换成 `/v1beta`，裸域名补 `/v1beta`。
- [detect](../../packages/llm/src/probe.ts) 对每种协议并发发一个最小流式请求（16 个输出 token），SDK 能解析出流才算成功；
  回的是网页（`text/html`）算失败。路径不带版本号的 Chat 与 Responses 地址返回 404 或网页时补 `/v1` 再试，成功就用补过的地址。
  试探模型：用户填了就都用它；否则每种协议从候选里挑自己的（[probeModel](../../packages/llm/src/endpoints.ts)：Anthropic 挑
  `claude`，Responses 挑 `gpt-`/`codex`/`o` 加数字，Gemini 挑含 `gemini` 的，Chat 挑不是 `claude` 的；先排除嵌入、语音、图片等），
  没有候选时先列模型。都没有时这种协议的结果是 `error: null`（请用户填一个）。结果不保存。
- [listModels](../../packages/llm/src/catalog.ts) 翻页取全：OpenAI 式读 `data` 或 `models`、`has_more` 时用 `after`；
  Anthropic `?limit=1000`、`after_id`；Gemini `?pageSize=1000`、`pageToken`，去掉 `models/` 前缀，只留支持 `generateContent` 的，
  `x-goog-api-key` 返回 401 时改用 `Bearer`。上下文窗口读 `context_length`、`context_window`、`max_context_length`、
  `max_input_tokens`、`inputTokenLimit`，同时识别显示名、输出上限、`tool_call`、`supported_parameters`、`thinking`、`reasoning`、`supported_reasoning_levels` 及 `reasoning_levels` 等。输入模态读 `modalities.input`、`input_modalities`、MIME 类型和 OpenRouter 的 `architecture.input_modalities`
  （没有 `file` 不说明读不了 PDF，因为它会替模型解析，所以只记“支持”或未知）。
- [testModel](../../packages/llm/src/gateway.ts) 只给模型一个没有执行函数的 `ping` 工具，先 `required`、仅在 HTTP 400 时再 `auto`；
  带上模型的 `extraBody` 和服务商的请求头。仅完整调用才记 `toolCalls: true`，明确拒绝工具才记 `false`。只返回文字、思考、参数不完整或输出截断均不判定为不支持。
- [testKey](../../packages/llm/src/probe.ts) 只用这一把 key 列模型；列模型返回 404 或 405 时对默认协议发最小请求。

## 状态与生命周期

`stream` 和 `step` 都只迭代一次，最后一个事件是 `end`，`call.outcome` 分 `success`、`failed`、`cancelled`。
迭代器不为模型或网络错误抛异常。`signal` 中止后不再产出文字或快照，以 `cancelled` 结束、`error` 为 `null`；
已中止的 `signal` 不发请求。

## 约束

- 扩展里的 [createGuardedFetch](../../apps/extension/src/platform/guarded-fetch.ts) 由调用方给出"这次请求所属服务商的全部
  origin"：后台每次请求时从已保存的设置取，设置页从草稿取。目标 origin 不在其中或没授权就不发出，`redirect: "error"`。
- 错误分类（[errors](../../packages/llm/src/errors.ts)）：401/403 `auth`；429 `rate-limit`；408 `timeout`；409 与 5xx `server`；
  400 且正文提到上下文长度、或 413，`context-length`；其他 4xx `bad-request`；200 之后断流与没有状态的 `TypeError` 是
  `network`；注入的 fetch 抛 `FetchBlockedError` 是 `no-permission`。
- 脱敏：`toLlmError` 与 `redact` 接受这个服务商的全部 key 与请求头的值（[secretsOf](../../packages/llm/src/request.ts)），
  长的先替换，再去掉形如 `sk-…` 的串，截到 300 字符。错误写进 `provider-status` 或显示前都已脱敏。
- 用量：拿不到就是 `null`。缓存命中先读原始字段（OpenAI、Ollama 的 `prompt_tokens_details.cached_tokens`，DeepSeek 的
  `prompt_cache_hit_tokens`）；Chat Completions 上 SDK 的统一值在服务商没说时是 0，所以只在其他协议上再读 SDK 的
  `inputTokenDetails.cacheReadTokens`（Anthropic、Gemini、Responses）。

## 验证

`pnpm --filter @sidesloth/llm test`：
[gateway.test.ts](../../packages/llm/src/gateway.test.ts)（Chat Completions 的文字与工具流、参数修写法、错误分类、重试、取消、
25 秒边界、`testModel`）、[protocols.test.ts](../../packages/llm/src/protocols.test.ts)（四种协议各一次问答与带工具的单步、
鉴权头、`store: false`、Anthropic 缓存、推理强度与输出上限、Anthropic thinking 与 DeepSeek `reasoning_content` 的回传、
Gemini 签名）、[request.test.ts](../../packages/llm/src/request.test.ts)（换 key 顺序、记住上次成功的 key、全部失败、每次尝试
单独计时、请求头不覆盖鉴权头、`extraBody`、多值脱敏）、[catalog.test.ts](../../packages/llm/src/catalog.test.ts)（三种列表、
地址推导、补 `/v1`、试探模型、`testKey`、schema 与 `resolveTarget`）。流夹具见[夹具说明](../../packages/llm/test/fixtures/README.md)。
