# 模型网关

把用户配置的 OpenAI 兼容服务商变成一个能流式出文字的 `Llm`，每次调用都以一条带结果、用量和脱敏错误的记录结束。
只在侧边栏（以及 Node 里的评测）运行，不碰 chrome API。

## 事实来源

[ProviderConfig](../../packages/llm/src/types.ts) 由设置页保存，边界上用
[providerConfigSchema](../../packages/llm/src/schema.ts) 校验（`baseURL` 必须是 http(s)，模型名非空，
`cheapModel` 可为 `null`）。请求经调用方注入的 `fetch` 发出；网关自己不持有任何网络入口。

## 运行路径

- [createLlm](../../packages/llm/src/gateway.ts) 同步返回；第一次 `stream` 才动态 import `ai` 与
  `@ai-sdk/openai-compatible`，所以引入这个包不会让 AI SDK 进侧边栏首屏。
- `streamText` 永远拿 `createOpenAICompatible(...).chatModel(id)` 的实例，从不传字符串模型名（字符串会走 AI SDK 的托管网关）。
  `includeUsage: true` 让请求带 `stream_options.include_usage`。`apiKey` 为空串时不发 `Authorization`（本地 Ollama）。
- 读 `fullStream`：`text-delta` 产出文字并记首 token 时间；`finish` 记结束原因与用量；`error`、`abort` 记下来。
  `onError` 显式设置，只收集错误，AI SDK 不再往控制台打印。
- `cheap` 档用 `cheapModel`，为 `null` 时退回 `mainModel`。
- [checkProvider](../../packages/llm/src/gateway.ts)（设置页"测试连接"）发一个最多 16 个输出 token 的请求。

## 状态与生命周期

每次 `stream` 只能迭代一次，最后一个事件一定是 `end`，结果在 `call.outcome` 里分 `success`、`failed`、`cancelled`；
迭代器不为模型或网络错误抛异常。`signal` 中止后不再产出文字，以 `cancelled` 结束、`error` 为 `null`；
已中止的 `signal` 不发请求。

## 约束

- 重试：`maxRetries: 1`，AI SDK 对 408、409、429、5xx 重试一次，其他 4xx 不重试。
- 错误分类（[errors](../../packages/llm/src/errors.ts)）：401/403 `auth`；429 `rate-limit`（`retryAfterMs` 取
  `retry-after-ms` 或 `retry-after`）；408 `timeout`；409 与 5xx `server`；400 且正文提到上下文长度、或 413，
  `context-length`；其他 4xx `bad-request`；200 之后断流（SDK 包成带成功状态的 API 错误）与没有状态的 `TypeError`
  都是 `network`；注入的 fetch 抛 `FetchBlockedError` 是 `no-permission`。AI SDK 的错误类按 `name` 匹配，不静态导入。
- 脱敏：错误信息里去掉配置的 key 和形如 `sk-…`、`key-…` 的串，截到 300 字符。
- 用量：拿不到就是 `null`，不当成 0。缓存命中从服务商原始用量取：OpenAI、Ollama 的
  `prompt_tokens_details.cached_tokens`，DeepSeek 的 `prompt_cache_hit_tokens`；AI SDK 在服务商没说时填 0，所以不用它的值。

## 失败与兼容

服务商不支持 `stream_options` 时会返回 400，归为 `bad-request`。没开 CORS 的服务商依赖侧边栏为其 origin 申请的主机权限。

## 验证

`pnpm test` 跑 [gateway.test.ts](../../packages/llm/src/gateway.test.ts)：注入回放 fetch，逐字节（37 字节一块）回放
[流夹具](../../packages/llm/test/fixtures/README.md)，断言文字、结束原因、用量（含缓存）、请求体里的模型名与
`include_usage`、401 不重试且 key 不出现在任何事件和控制台、429/408/503 各重试一次、上下文超长、断流保留已出文字、
`FetchBlockedError`、中途取消、已中止不发请求、`checkProvider`、配置校验。夹具按服务商文档手写，拿到 key 后换成录制的流。
[createFakeLlm](../../packages/llm/src/testing.ts)（`@sidesloth/llm/testing`）给 core 和侧边栏的测试用。
