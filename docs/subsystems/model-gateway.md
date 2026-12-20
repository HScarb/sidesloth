# 模型网关

把用户配置的 OpenAI 兼容服务商变成 [Llm](../../packages/llm/src/types.ts)。后台用它跑问答的文字流和 Agent 单步，
侧边栏设置页用它测试连接，Node 里的评测也能用。网关不碰 chrome API，不编排多步循环，不保存会话。

## 事实来源

- [ProviderConfig](../../packages/llm/src/types.ts) 由设置页保存，边界上用
  [providerConfigSchema](../../packages/llm/src/schema.ts) 校验（`baseURL` 必须是 http(s)，模型名非空，
  `cheapModel` 可为 `null`）。所有请求经调用方注入的 `fetch` 发出。
- [SettingsView](../../apps/extension/src/ui/SettingsView.tsx) 在测试连接得到明确结果后经
  [saveToolSupport](../../apps/extension/src/platform/settings.ts) 写 `chrome.storage.local` 的 `capabilities`，
  和 `settings` 分开。键是服务商 origin、`/`、主模型名拼接而成，值为 `{ toolCalls, testedAt }`（时间戳为毫秒）。
  `loadToolSupport` 只读这个组合：换 origin 或模型名不沿用旧结果，同 origin 换路径或 key 不影响结果。
  没测过或读取、校验失败返回 `undefined`，面板只在明确为 `false` 时禁用 Agent。读不出原记录时不覆盖它。

## 运行路径

- [createLlm](../../packages/llm/src/gateway.ts) 同步返回。侧边栏只在测试连接时动态加载 `ai` 与
  `@ai-sdk/openai-compatible`；后台经典脚本的构建会将这些导入内联。
- `streamText` 永远拿 `createOpenAICompatible(...).chatModel(id)` 的实例，从不传字符串模型名（字符串会走 AI SDK 的托管网关）。
  `includeUsage: true` 让请求带 `stream_options.include_usage`。`apiKey` 为空串时不发 `Authorization`（本地 Ollama）。
- `stream` 读 SDK 的 `result.stream`，将非空 `text-delta` 作为文字增量发出。`cheap` 档用 `cheapModel`，为 `null` 时退回 `mainModel`。
- `step` 用主模型，接收 `system`、`ModelMessage[]`、工具定义、`toolApproval` 和 `signal`。`isStepCount(1)` 限制为一步，
  `toolCallConcurrency: 1` 让工具串行执行。`toUIMessageStream` 不发送推理文字；`readUIMessageStream` 把流拼成
  `parts` 快照，每次替换上一次快照，不是追加。何时继续、暂停和存盘由 [Agent 循环](../../packages/core/src/agent.ts) 决定。
- [checkProvider](../../packages/llm/src/gateway.ts) 只给主模型一个没有执行函数的 `ping` 工具，最多 16 个输出 token。
  先用 `toolChoice: "required"`，仅在 HTTP 400 时再用 `"auto"`。收到工具调用就算支持；只回文字、或回退后仍明确拒绝工具，
  返回连接成功、`toolCalls: false`。设置变更或关闭设置页会取消尚未完成的检测。

## 状态与生命周期

`stream` 和 `step` 都只迭代一次，最后一个事件是 `end`，`call.outcome` 分 `success`、`failed`、`cancelled`。
迭代器不为模型或网络错误抛异常。`signal` 中止后不再产出文字或快照，以 `cancelled` 结束、`error` 为 `null`；
已中止的 `signal` 不发请求。首 token 时间取首次非空文字增量。结束原因区分 `stop`、`length`、`content-filter`、
`tool-calls` 和 `other`，出错或取消为 `null`。

审批后继续时，调用方用 `initialParts` 只传上一步已经答复的工具（`approval-responded`）。SDK 先按消息中的答复执行或拒绝工具，
更新快照开头的这些 part，再追加新一步的 `step-start` 和后续内容。网关把副本交给 SDK，原记录不被就地修改。

## 约束

- 扩展里的 [createGuardedFetch](../../apps/extension/src/platform/guarded-fetch.ts) 在每次请求（含重试）时读取配置，
  只允许已保存且获授权的服务商 origin，拒绝重定向。每次 `fetch` 等响应头最多 25 秒，避免触发后台 30 秒限制。
  超时中止这次请求，记为 `timeout`，没有 HTTP 状态码；不取消调用方的 signal。拿到响应头立即撤销计时，长回答仍可由用户停止。
- 重试：`maxRetries: 1`，AI SDK 对 408、409、429、5xx 重试一次，其他 4xx 不重试。工具检测的 400 回退仅用于测试连接。
- 错误分类（[errors](../../packages/llm/src/errors.ts)）：401/403 `auth`；429 `rate-limit`（`retryAfterMs` 取
  `retry-after-ms` 或 `retry-after`）；408 `timeout`；409 与 5xx `server`；400 且正文提到上下文长度、或 413，
  `context-length`；其他 4xx `bad-request`；200 之后断流与没有状态的 `TypeError` 都是 `network`；
  注入的 fetch 抛 `FetchBlockedError` 是 `no-permission`。
- 脱敏：在把流转为 UI 片段前取得原始错误用于分类。模型错误不打印到控制台，错误信息里去掉配置的 key 和形如 `sk-…`、
  `key-…` 的串，截到 300 字符。工具抛错时由 SDK 隐去错误详情，快照保留 `output-error`，不当作模型请求失败。
- 用量：拿不到就是 `null`，不当成 0。缓存命中从服务商原始用量取：OpenAI、Ollama 的
  `prompt_tokens_details.cached_tokens`，DeepSeek 的 `prompt_cache_hit_tokens`；AI SDK 在服务商没说时填 0，所以不用它的值。

## 失败与兼容

服务商不支持 `stream_options` 时会返回 400，归为 `bad-request`。没开 CORS 的服务商依赖侧边栏为其 origin 申请的主机权限。
检测时服务商忽略 `required`、只回文字会触发 SDK 的 `AI_ToolChoiceViolationError`，这是一次否定的检测结果。
鉴权、网络、模型名错误等连接失败不写检测结果。未检测的模型在 Agent 首步返回提到 tool 的 `bad-request` 时，
由循环判为 `no-tools`，网关不改写原错误分类。

## 验证

- `pnpm --filter @sidesloth/llm test` 跑 [gateway.test.ts](../../packages/llm/src/gateway.test.ts)：注入回放 fetch，
  每 37 字节一块回放[流夹具](../../packages/llm/test/fixtures/README.md)，覆盖文字与工具流、审批与续跑、用量、
  结束原因、错误分类与脱敏、重试、取消、工具检测与 400 回退。假时钟检查 25 秒响应头边界和长正文不被截断。
  [createFakeLlm](../../packages/llm/src/testing.ts) 供固定流程的纯文字脚本测试使用。
- `pnpm --filter @sidesloth/extension test src/platform/settings.test.ts src/ui/SettingsView.test.tsx` 覆盖
  [能力记录和请求守卫](../../apps/extension/src/platform/settings.test.ts)，以及[设置页](../../apps/extension/src/ui/SettingsView.test.tsx)
  的检测提示、存储与配置变更后的迟到响应。
