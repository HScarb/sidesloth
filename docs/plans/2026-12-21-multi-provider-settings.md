---
title: 多个模型服务商、设置页与侧边栏模型菜单
status: in-progress
date: 2026-12-21
updated: 2026-12-27
owner: sidesloth owner
authors: [claude]
decided: 2026-12-21
supersedes: none
superseded-by: none
---

# 多个模型服务商、设置页与侧边栏模型菜单

> 来源：owner 在 2026-12-21 的讨论（对照 `references/read-frog` v1.70.0 的设置页与 `chat-model-menu.tsx`，以及本机的 magpie 供应商编辑器），
> 以及一次独立检视。
> 范围：模型设置从"一个 OpenAI 兼容服务商"改成"多个服务商、四种协议、每个服务商多个 API Key、每个模型单独的参数"；设置从侧边栏
> 挪到独立的设置页；侧边栏加模型菜单；只用一个模型，去掉便宜模型。交互以[原型](../design/prototypes/2026-12-21-model-providers.html)为准。
> 实现中如需偏离，先更新本文，在变更记录里写明并取得 owner 同意。

## 0. 定位

现在只能配一个服务商、一个接口地址和一个 key，只支持 OpenAI 兼容的 Chat Completions。用户常见的情况是：官方服务商、公司网关和
本机 Ollama 同时在用；中转站同时提供 OpenAI 和 Anthropic 两种接口；一个服务商有个人和团队两个 key。侧边栏的设置界面也放不下
这些内容。

这次交付给用户的变化：

- 设置页在新标签页打开，可以添加多个服务商。每个服务商填一个接口地址，点"检测协议"就知道它支持哪几种协议。
- 可以从服务商获取模型列表、勾选要用的模型、手动添加模型、逐个测试，并给每个模型单独设参数。
- 侧边栏输入框旁边有模型菜单，随时换模型、调推理强度。

## 1. 已定决策

| 项 | 决定 |
| --- | --- |
| 协议 | 支持四种：OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic Messages、Gemini generateContent。每个服务商每种协议各存一个地址，另选一个默认协议 |
| 服务商种类 | 这一版只有自定义服务商，不做预设 |
| 设置位置 | 独立设置页 `options.html`，在新标签页打开。侧边栏不再有设置界面；齿轮按钮和模型菜单里的"管理模型服务"打开设置页，已打开就切过去 |
| 设置页导航 | 两项："模型服务"和"对话与数据"。"对话与数据"这一版只有"删除所有对话"。"隐私与权限"以后再做 |
| 模型 | 只用一个模型：问答、总结（含长页面分组总结）、Agent 都用它。去掉便宜模型和 `tier` |
| 选模型 | 侧边栏模型菜单和设置页顶部的"使用的模型"是同一个设置，全局一份，不按会话或窗口区分；改了立即生效，不经过保存条 |
| 推理强度 | 每个模型一个设置：默认（不发送）、Low、Medium、High，用 AI SDK 的 `reasoning` 参数，由 SDK 换成各协议的字段。侧边栏菜单里用分段按钮选，模型按钮上直接写档位名称；设置页的模型参数里是同一个值，改了立即生效 |
| 凭证 | 界面上叫"API Key"。一个服务商可以有多个，按顺序使用，遇到 401、403、429 换下一个；可以没有（本机 Ollama） |
| 接口地址换站点 | 不做特别处理：用户改了地址，已保存的 API Key 照常发给新地址（取代 M0 的"站点变了就清掉 key"） |
| 代理 | 不申请 `proxy` 权限（它不能设为可选权限，安装时会提示"读取和更改您在所有网站上的所有数据"，而且只能按域名接管整个浏览器的代理）。请求跟随浏览器和系统的代理；连不上时提示用户在代理工具里给这个域名加规则 |
| 旧设置 | 不迁移。`settings` 与 `capabilities` 两个旧键直接删除，用户重新配置 |
| 模型信息来源 | 服务商列表和用户设置之外，随包提供从固定 models.dev 快照提炼的离线索引。扩展不访问 models.dev 等第三方目录（隐私硬约束：网络请求只发往用户配置的服务商和正在处理的站点） |
| 请求超时 | 不开放设置。沿用 25 秒内拿到响应头的上限（Chrome 会在 fetch 30 秒没有响应时终止后台） |
| 参考实现 | read-frog 是 GPL-3.0，只借鉴设计，不复制代码。magpie 是 MIT，§3.4 列出的地址规范化、试探模型挑选、鉴权头与 Gemini 列模型的规则可以移植成 TypeScript，移植的文件头保留 magpie 的版权声明并写进 THIRD_PARTY_NOTICES.md。整体保持 Apache-2.0 |

## 2. 范围

**这一版做：**

- 新的设置结构；设置、模型选择、检测与测试结果分三个键存。
- 模型网关支持四种协议；同一服务商多个 API Key 轮换；请求头、额外请求体与每个模型的采样、推理参数。
- 协议检测、获取模型列表（与上次比较）、测试模型（含工具调用检测）、测试 API Key。
- Agent 多步调用时，把本回合的推理内容与服务商附带的状态传回同一个模型（§3.3）。
- 设置页：服务商列表与详情（连接、API Key、模型、高级）、模型参数抽屉、保存条、删除服务商、站点授权、"对话与数据"页、窄窗口布局。
- 侧边栏：去掉设置界面；模型菜单与推理强度；Agent 开关按所选模型的工具调用能力启用或禁用。
- core 的上下文预算按模型的上下文窗口调低。

**以后做：** 图片输入与对应的能力标记；API Key 排序；预设服务商；"隐私与权限"页（已授权站点列表与撤销）；按会话记住模型；余额与用量；路由分组与自动换模型；
配置导入导出；可选口令加密（v1 设计里已有）。

**明确不做：** 代理设置（见 §1）；运行时联网查第三方目录；可调的请求超时；把 API Key 显示回界面。

## 3. 设计

### 3.1 分工

```mermaid
flowchart LR
  O[设置页 options.html] -- 唯一写入 --> S[(providers)]
  O -- 写 --> C[(model-choice)]
  P[侧边栏] -- 写 --> C
  O -- 写 --> ST[(provider-status)]
  P -- 读 --> S
  P -- 读 --> ST
  O -- 检测 获取 测试 --> M[模型服务商]
  O -- clear 命令 --> R[后台运行时]
  P -- 打开设置页 --> O
  R -- 读 --> S
  R -- 读 --> C
  R -- 问答 总结 Agent --> M
```

| 位置 | 放什么 |
| --- | --- |
| `packages/llm` | 设置的 schema 与类型；按协议选 provider 包；请求整形（API Key、请求头、额外请求体、换 key 重试）；`listModels`、`detect`、`testModel`、`testKey`；脱敏。不碰 chrome API，能在 Node 里测 |
| `apps/extension/src/platform/settings.ts` | 读写三个键；`provider-status` 的串行写入队列；站点授权的请求与查询 |
| `guarded-fetch` | 只放行这次请求所属服务商的地址所在的 origin，且该 origin 已授权，不跟随重定向 |
| 设置页 | 全部设置界面；检测、获取、测试在设置页里直接发请求（懒加载 AI SDK），不经后台 |
| 后台 | 读 `providers` 与 `model-choice`，用所选模型执行问答、总结与 Agent；接受设置页发来的 `clear` |
| 侧边栏 | 模型菜单；写 `model-choice`；读 `providers` 与 `provider-status` 决定菜单内容和 Agent 是否可用 |
| `packages/core` | `FlowOptions` 增加上下文预算，替换现在的模块常量（§3.3） |

### 3.2 存储

全部在 `chrome.storage.local`，`zod/mini` 校验。读不出时和现在一样报"读取失败"，不当成"未配置"，不用默认值覆盖。

**`providers`**：只由设置页写（保存时整体写入）。

```ts
type ProviderSettings = { version: 2; providers: Provider[] };
type Protocol = "chat" | "responses" | "anthropic" | "gemini";
type Provider = {
  id: string;                    // crypto.randomUUID()
  name: string;
  enabled: boolean;
  protocol: Protocol;            // 默认协议，必须有地址
  endpoints: Partial<Record<Protocol, string>>;   // 各协议 provider 包的 baseURL，见 §3.4
  keys: { id: string; label: string; key: string; enabled: boolean }[];
  headers: { name: string; value: string }[];
  models: Model[];
  fetchedAt: number | null;
};
type Model = {
  id: string;                    // 发给服务商的模型 ID，同一服务商内唯一
  enabled: boolean;              // 出现在侧边栏模型菜单里
  source: "list" | "manual";
  listed: boolean;               // 最近一次获取的列表里还有它；false 且 enabled 时显示"列表中已无"
  info: { contextWindow?: number; reasoning?: boolean }; // 只来自服务商列表
  prefs: {
    displayName: string;
    protocol: Protocol | "auto";
    tools: "auto" | "yes" | "no";
    reasoning: "auto" | "yes" | "no";
    contextWindow: number | null;
    maxOutput: number | null;
    temperature: number | null;  // null 表示不发送
    topP: number | null;
    extraBody: string;           // JSON 对象的文本，空串表示没有
  };
};
```

**`model-choice`**：侧边栏和设置页都写，改了立即生效。

```ts
type ModelChoice = {
  selected: { provider: string; model: string } | null;
  effort: Record<string /* `${providerId}/${modelId}` */, "low" | "medium" | "high">;  // 没有记录表示默认
};
```

**`provider-status`**：测试结果，只由设置页写。协议检测的结果只在页面里显示，不保存（§3.4）。

```ts
type ProviderStatus = Record<string /* provider id */, {
  keys: Record<string /* key id */, Result>;
  models: Record<string /* model id */, Result & { protocol?: Protocol; toolCalls?: boolean }>;
}>;
type Result = { ok: boolean; ms?: number; error?: string; testedAt: number };
```

- 错误文字是脱敏后的 `LlmError`（§3.3）。
- 删除服务商、API Key 或模型时，设置页在保存后清掉 `model-choice` 与 `provider-status` 里对应的项；`selected` 指向它们时清空。
- `selected` 指向的服务商或模型不存在、被停用或没启用时，视为"还没有选择"。
- 安装或更新时（`runtime.onInstalled`）删除旧的 `settings` 与 `capabilities` 键。

**有效能力**：工具调用 = `prefs.tools` 不是 `auto` 时取它，否则取最近一次测试的 `toolCalls`，再否则"未知"。"未知"允许用 Agent，
第一步遇到与工具有关的 `bad-request` 时照现在的规则按 `failed: no-tools` 结束。推理同理（`prefs.reasoning` 不是 `auto` 时取它，否则取
`info.reasoning`，再否则"未知"）。推理是"不支持"时不能选推理强度；"未知"时可以选，由服务商决定接不接受（`openai-compatible` 会把
`reasoning_effort` 原样发出，不支持的模型可能返回 400，所以用户可以在参数里设成"不支持"）。推理能力还决定输出上限（§3.3）。

`effort` 的键在第一个 `/` 处分开：服务商 id 是 UUID，不含 `/`；模型 ID 可以含 `/`（例如 `openai/gpt-4o`）。

### 3.3 模型网关

**协议与包**：

| 协议 | AI SDK 用法 | 鉴权头 |
| --- | --- | --- |
| Chat Completions | `@ai-sdk/openai-compatible` 的 `chatModel` | `Authorization: Bearer` |
| Responses | `@ai-sdk/openai` 的 `responses`，`providerOptions.openai.store: false` | `Authorization: Bearer` |
| Anthropic | `@ai-sdk/anthropic`，请求级 `providerOptions.anthropic.cacheControl: { type: "ephemeral" }` | 地址在 `anthropic.com` 下时只发 `x-api-key`；其他站点 `x-api-key` 与 `Authorization: Bearer` 都发 |
| Gemini | `@ai-sdk/google` | `x-goog-api-key` |

一次调用用哪种协议：模型的 `prefs.protocol`，是 `auto` 时用服务商的默认协议。请求的生成与流的解析都交给 `ai` 和 provider 包。
后台是经典脚本，不能按需加载，四个包都会打进 `background.js`（§5）。

- Responses 显式不让服务商保存回答（OpenAI 默认会在服务端保存），与隐私约束一致；这也意味着不使用 `previous_response_id`。
  SDK 只让它认识的模型 ID 推理（不认识的 ID 会丢掉 `reasoning`），所以模型的推理能力是"支持"、或设了推理强度时发
  `providerOptions.openai.forceReasoning: true`，能力是"不支持"时发 `false`。
- Anthropic 只有带 `cacheControl` 才会缓存提示前缀。请求级设置让 SDK 把缓存断点放在每次请求的最后一块，Agent 每一步都能读回前一步的前缀。
- Anthropic 兼容的中转站有的只认 `Bearer`，只发 `x-api-key` 会得到 401，被当成 key 无效而换遍所有 key。两种头都发是 magpie
  `AuthHeaders`（`internal/provider/test.go`）的规则：Anthropic 官方只接受 `x-api-key`，其他兼容站点两种都接受。

**请求整形**：网关包一层 `fetch`，按顺序：

1. 设鉴权头。Responses、Anthropic、Gemini 直接构造 `/internal` 的模型类（§5），不经工厂函数，也就不读 `apiKey`；
   它们的 `headers` 只给 Anthropic 的 `anthropic-version`。包装层按上表设置或删除 `Authorization`、`x-api-key`、
   `x-goog-api-key`：有可用的 key 就设，没有 key 时删掉，不发空的鉴权头。
2. 加服务商的请求头，不能覆盖鉴权头。
3. POST 且是 JSON 时，把模型的 `extraBody` 合并进请求体的顶层，冲突时以 `extraBody` 为准。
4. 响应是 401、403 或 429 且还有没试过的 key：换下一把重发同一个请求。响应头到了才判断，流式正文还没开始读，重发是安全的。
   包装层按服务商记住上一次成功的 key（只在内存里），下次从它开始。所有 key 都失败时按最后一次的错误分类。SDK 自己的
   `maxRetries: 1` 保留（覆盖网络错误与 5xx）；所有 key 都 429 时 SDK 会再整轮试一次，一次调用最多发出"key 数 × 2"个请求。

fetch 的嵌套从外到内：SDK → 换 key → 25 秒响应头超时 → guarded fetch。超时套在每一次尝试上，换下一把 key 时重新计时；
套在换 key 外面的话，几把 key 共用 25 秒，后面的 key 几乎没有时间。

**参数**：`temperature`、`topP` 不为空时发送；推理强度不是默认时作为 `streamText` 的 `reasoning` 传入（SDK 包内文档
`docs/03-ai-sdk-core/26-reasoning.mdx`：各 provider 换成自己的字段）。

**输出上限**：现有调用的上限很小（问答和总结 1500，分组总结 600，测试 16），推理 token 计入上限时会被截断。各协议的算法不同：

- Anthropic：开 thinking 时 SDK 发出的 `max_tokens` 是"调用传的上限 + 推理预算"，预算按 SDK 内置的模型表算（不认识的模型 ID
  按 4096），与调用传的上限无关；只有认识的 Claude 模型才截到模型上限。所以 Anthropic 协议沿用现在的上限，不放开，否则请求会超过
  模型上限（`@ai-sdk/anthropic` 的 `resolveAnthropicReasoningConfig` 与 `getArgs`）。
- Chat Completions、Responses：推理 token 计入 `max_tokens` / `max_output_tokens`，要放开。
- Gemini：推理预算同样按 SDK 内置的模型表换算。thinking token 是否计入 `maxOutputTokens` 没有 key 实测，先按"计入"处理，
  与 Chat Completions、Responses 一样放开：不计入时放开也只是用服务商的默认上限，不会截断。实测留在手动清单。

| 调用 | 推理强度 | 输出上限 |
| --- | --- | --- |
| 问答回答、总结的最后一步、Agent 每一步 | 按用户设置 | 需要放开的协议上，设了推理强度或推理能力是"支持"（§3.2）时不传上限，用服务商的默认值；其余情况沿用现在的上限 |
| 分组总结、检测、测试 | 不传 | 沿用现在的上限 |

`prefs.maxOutput` 不为空时，所有调用都传它与上表结果中较小的一个（"不传"时直接传它）。

**Agent 多步的推理与服务商状态**：服务商会在回答上附带下一步必须原样传回的状态：Anthropic 的 thinking 块与签名、Gemini 的
thought signature、OpenAI Responses 的 item id、DeepSeek 推理模式的 `reasoning_content`（`openai-compatible` 只在消息里有
reasoning part 时才回传）。现在 `gateway.ts` 设了 `sendReasoning: false`，`chat-schema.ts` 的工具 part 用 `z.object` 剥掉了
`callProviderMetadata`，`projection.ts` 拼 `tool-call` 时不带 `providerOptions`，所以都传不回去：Anthropic 开 thinking 后带工具的
下一步会被拒（第一阶段用录下的真实流确认），DeepSeek 推理模式带工具同理；Gemini 3 缺签名时 SDK 会注入
`skip_thought_signature_validator` 并告警，不报错但效果变差。做法（借鉴 read-frog `utils/chat/context.ts` 的 `stripProviderState`
与 `contextFingerprint` 的思路，代码自己写）：

- 网关在 Agent 步骤里保留 reasoning part（`sendReasoning: true`）与 part 上的服务商元数据；会话 schema 接受 reasoning part 与工具 part 的
  `callProviderMetadata`。界面怎么显示 reasoning part 由[展示 Agent 的动作](2026-12-21-agent-activity-display.md)决定。
- 回答的元数据记下这些状态是谁写的：服务商 id、模型 ID、协议。
- `projection` 只对**当前回合**、且写下它们的服务商、模型、协议与这次调用相同时，把 reasoning part 与 `providerOptions` 原样传回；
  否则全部去掉（只去一部分也会被拒，例如 OpenAI 的 item id 缺了配套的 reasoning item）。之前的回合一律去掉，与现在一样只发文字与工具结果。
- 回合中途换了模型（恢复运行时所选模型已变）按"不同"处理。

**缓存命中的统计**：`cachedOf` 先读原始字段（OpenAI、Ollama 的 `prompt_tokens_details.cached_tokens`，DeepSeek 的
`prompt_cache_hit_tokens`）；没有时，Chat Completions 以外的协议再读 SDK 统一后的 `usage.inputTokenDetails.cacheReadTokens`。
Chat Completions 上 SDK 在服务商没说时填 0，会被误读成"没有命中"，所以不用它的统一值。

**脱敏**：`toLlmError` 与 `redact` 改为接受一组秘密值：这个服务商的全部 key 和全部请求头的值。错误写进 `provider-status`、显示在
界面上之前都经过它。

**接口**：

- `createLlm(target, opts)`：`target` 是解析好的一份"服务商、模型、协议、参数、推理强度"。`stream` 不再有 `tier`；新的 `CallRecord`
  不写 `tier`，`model` 记成"服务商名 / 模型 ID"。回答元数据的 `model`（现在是 `runtime.ts` 里的 `provider.mainModel`）改记开始回答时
  模型的显示名称，之后改名不影响旧回答。
- `listModels(provider, protocol, opts)`，都翻页取全：
  - Chat Completions 与 Responses：`GET {地址}/models`，列表在 `data` 里，也接受 `models`；有 `has_more` 时用 `last_id` 接着取。
  - Anthropic：`GET {地址}/models?limit=1000`（带 `anthropic-version`），`has_more` 时用 `after_id` 接着取。
  - Gemini：`GET {地址}/models?pageSize=1000`，用 `nextPageToken` 接着取；去掉 ID 的 `models/` 前缀；只留
    `supportedGenerationMethods` 含 `generateContent` 的（列表里还有嵌入、Imagen、Veo）；`x-goog-api-key` 返回 401 时用 `Bearer` 再试
    一次（有的中转只认 `Bearer`）。这一条移植 magpie 的 `FetchGemini`（`internal/catalog/gemini_list.go`）。
  - 能从列表读到的上下文窗口（`context_length`、`inputTokenLimit` 等）与推理（Gemini 的 `thinking`）才写进 `info`。
- `detect(...)`、`testModel(...)`、`testKey(...)`：见 §3.4。

**上下文窗口**：取 `prefs.contextWindow`，否则 `info.contextWindow`，经 `FlowOptions.contextTokens` 传给 core。只用来**调低**预算：
问答与总结的 `CONTEXT_TOKENS`（24,000）和 Agent 的 `AGENT_CONTEXT_TOKENS`（32,000）都取"现有值"与"上下文窗口的一半"中较小的一个。
不会因为模型窗口大而调高预算，现有成本和速度不变。

### 3.4 检测、获取与测试

**地址**：存的是各协议 provider 包的 `baseURL`（SDK 在它后面拼 `/chat/completions`、`/responses`、`/messages`、
`/models/{id}:streamGenerateContent`）。用户填一个地址，按 magpie 的 `DetectBase`（`internal/provider/detect.go`）推出四个候选地址，
移植成 TypeScript：

1. 去掉首尾空白与末尾的斜杠；粘贴的是完整端点时去掉 `/chat/completions`、`/responses`、`/v1/messages`、`/messages`，以及 Gemini 的
   `/models/{id}:generateContent` 一类后缀。
2. Chat Completions 与 Responses：只有裸域名（没有路径）才补 `/v1`；路径里已有版本号的（智谱 `…/api/paas/v4`、火山方舟 `…/api/v3`、
   阿里云 `…/compatible-mode/v1`）原样用。
3. Anthropic：去掉末尾的 `/v1` 得到根地址，baseURL 是"根地址 + `/v1`"（DeepSeek 的 `https://api.deepseek.com/anthropic` 由此得到
   `…/anthropic/v1`）。
4. Gemini：路径正好是 `/v1` 时换成 `/v1beta`，裸域名补 `/v1beta`，其余原样用。
5. 路径不带版本号的 Chat Completions 与 Responses 地址（例如中转的 `…/openai`），检测时先原样试；返回 404，或者返回的是网页（HTML，
   不是接口的回复）时，补 `/v1` 再试一次，成功就采用补了 `/v1` 的地址（magpie 的 `missingV1` 与 `servedPage`）。

"手动填写各协议地址"时原样保存，不做上面的推导。

**检测协议**：每种协议都用它自己的最小请求确认，最多 16 个输出 token，经对应的 provider 包以**流式**发出，与实际运行一致（只支持流式的
中转在非流式请求上会报错，magpie 的 `StreamRequired` 就是为此补的重试）；SDK 能按这种协议解析出流才算成功。四种协议并发检测。
列模型只用来找模型，不作为协议是否可用的依据（几种协议的列模型地址常常是同一个网址）。检测会产生很少的费用，界面上写明。

试探用的模型：用户在"试探用的模型"里填了就四种协议都用它。没填时**每种协议各挑一个**（magpie 的 `detectModel`），候选依次是这个
服务商已启用的模型和列表里的模型，先排除嵌入、重排、语音、图片模型（按 `embed`、`rerank`、`tts`、`whisper`、`image` 等关键词）：

| 协议 | 优先挑 |
| --- | --- |
| Anthropic | ID 以 `claude` 开头的（去掉 `vendor/` 前缀后比较） |
| Responses | `gpt-`、`codex` 开头，或 `o` 加数字开头的 |
| Gemini | ID 含 `gemini` 的 |
| Chat Completions | 不是 `claude` 的 |

没有优先的就取第一个剩下的。中转站常常只在某种协议上提供某一类模型，用同一个模型试四种协议会把可用的协议误判成不可用。都没有时
提示用户填一个。结果只显示、不保存，用户点"采用检测结果"才写进草稿。

地址在 `api.openai.com` 且 Responses 可用时，"采用检测结果"把默认协议设为 Responses：`openai-compatible` 发的是 `max_tokens`，
OpenAI 的推理模型不接受。

**获取模型列表**：用默认协议的列模型；失败时依次试其他已配置的协议。与上次比较：新出现的标"新"；不在列表里但已启用的设 `listed: false`，
显示"列表中已无"；不在列表里也没启用的删除；手动添加的不受影响。

**测试模型**：沿用现在 `checkProvider` 的做法（流式，只带一个无执行函数的 `ping` 工具，先 `required` 再 `auto`），得到耗时和
`toolCalls`。带上模型的 `extraBody` 与服务商的请求头，与实际调用一致。"测试已启用"三个一组并发。

**测试 API Key**：用这一把 key 列模型；服务商不支持列模型时，对默认协议发最小请求。

**写结果**：`provider-status` 的写入在每个页面里排成一条队列，每次读最新值、只改自己那一项、写回，所以三个并发测试不会互相覆盖。

### 3.5 站点授权与请求守卫

- [标签页引用计划](2026-12-21-tab-references.md)实施后，服务商 origin 一般在安装时已授权，`permissions.request` 只在用户限制访问后才需弹窗。
- 每个服务商可能有多个 origin（四个地址可以在不同站点）。检测、获取、测试、保存都是用户点击，在点击处理函数里第一个调用
  `permissions.request`，一次请求这个服务商用到的全部 origin。
- 授权按 origin 记，同一 origin 的多个服务商共用。设置页在连接区显示"还没有访问某个站点的权限"和"允许访问"。
- guarded fetch 改为由调用方传入"这次请求所属服务商的全部 origin"：目标 origin 不在其中、或没授权，就不发出。后台从已保存的设置取；
  设置页检测与测试时从草稿取（还没保存的服务商也能测）。仍然 `redirect: "error"`。
- 运行时记录的"本回答用到的 origin"（撤销授权时据此停止运行）改为这次调用实际用到的地址的 origin，不再取唯一的 `baseURL`。
- 补 `/v1` 再试（§3.4）的地址与原地址同一个 origin，不需要另外授权。
- 连不上（网络错误）时，检测结果和测试结果显示"连不上 {域名}"，并提示：需要代理时，在系统代理或代理扩展里给这个域名加规则。

### 3.6 设置页

以原型为准。新入口 `entrypoints/options/`（`index.html` 加 `<meta name="manifest.open_in_tab" content="true">`，WXT 生成
`options_ui`）。用 Solid 2，与侧边栏共用 palette、i18n 与基础组件；整个设置界面不进侧边栏包。路由用 `location.hash`
（`#/models`、`#/data`），不引入路由库。

- **模型服务**：
  - 顶部"使用的模型"下拉：列出所有已启用服务商的已启用模型，改了立即写 `model-choice`。
  - 左边服务商列表：状态点与说明（几个 API Key、几个模型；有 key 不可用或模型测试失败时提醒）和"添加"。
  - 右边详情：
    - 连接：接口地址、"检测协议"、"试探用的模型"、四条协议探测线（地址、耗时或失败原因、默认协议）、"采用检测结果"、"手动填写各协议地址"、授权提示。
    - API Key：列表（名称、末四位、测试结果、启用开关、测试、删除）、添加（名称与 key，"测试并添加"）。按添加顺序使用，这一版不能排序
      （换 key 会记住上次成功的那把，顺序影响很小）。可以没有。
    - 模型："已启用 / 全部 / 新增"筛选、搜索、重新获取、测试已启用、添加模型、每行的启用勾选、能力标签、测试结果、单个测试、参数。
    - 高级：请求头。
  - 删除服务商要确认；正在使用的模型属于它时说明删除后要重新选。
- **模型参数抽屉**：显示名称、协议、工具调用 / 推理（自动、支持、不支持，显示自动检测的结果）、上下文窗口、最大输出、温度、
  Top P、推理强度、额外请求体（校验是 JSON 对象，不合法时不能保存）。推理强度写 `model-choice`、立即生效；其余随服务商一起保存。
- **对话与数据**：删除所有对话（先确认）。经后台的 `clear` 命令执行。后台的来源核对改为比较 `sender.url` 的 origin 加 pathname
  （设置页的网址带 hash），放行 `options.html` 的 `clear`，其余命令仍只接受侧边栏。
- **保存条**：`providers` 有未保存的更改时出现，"放弃更改"与"保存"。新服务商要有名称和至少一个地址才能保存。有未保存的更改时关闭标签页，
  用 `beforeunload` 提示。
- **外部变化**：`providers` 在别处被改了（另一个设置页标签页）：没有草稿就重新读；有草稿时在保存条上说明"设置在另一个标签页里改过，保存会覆盖它们"。
- **窄窗口**：宽度不够时导航收到顶部，服务商列表与详情分两级。

API Key 保存后不再显示全文，只显示末四位；输入框不回填。

### 3.7 侧边栏

- 去掉 `SettingsView` 和 `App.tsx` 里的切换。齿轮按钮调用 `runtime.openOptionsPage()`（第二阶段核实它在设置页已打开时切到那个
  标签页；不是的话先 `tabs.query` 找到再切）。
- **模型菜单**（参照 read-frog 的 `chat-model-menu.tsx`）：在输入框底部、问答 / Agent 开关右边。按钮显示模型的显示名称，有推理强度时
  后面跟档位名称，再加一个下拉箭头。点击向上展开：按服务商分组的单选项（选中的有勾）；不支持工具调用的标"只能问答"，最近测试失败的
  标"测试失败"，都仍然可选；所选模型的推理不是"不支持"时，下面是推理强度的分段按钮；最后一项"管理模型服务"。键盘打开时焦点落在选中的
  那一项，上下方向键移动，Esc 关闭并回到按钮；推理强度用左右方向键换档。
- 换成不支持工具调用的模型时，模式切回问答，Agent 开关锁上，输入框下面说明原因；原来的"去设置换模型"改为打开模型菜单。
- 还没有可用模型时，按钮显示"选择模型"，发送按钮不可用，下面给"打开设置添加服务商"。
- 回答下方显示的模型名用"显示名称"。
- 侧边栏监听三个键的变化，菜单与 Agent 开关随之更新。

## 4. 安全与隐私

- manifest：新增 `options_ui`（不是权限）。本计划不新增任何权限；`proxy` 不申请。站点权限的后续变化见 §3.5。
- 网络目的地不变：只发往用户配置、且已授权的服务商地址。新增的请求种类是列模型与检测，同样经 guarded fetch。
- 改接口地址后已保存的 key 照常发给新地址（§1）。隐私说明写明：key 会发给你在这个服务商下填写的所有地址。
- API Key 仍以明文存在 `chrome.storage.local`，不同步；界面只显示末四位；错误文字按 §3.3 脱敏后才保存和显示。
- Responses 协议请求时设 `store: false`，不让服务商保存回答。Agent 当前回合的推理内容存在本机的会话记录里，只发回写下它的同一个模型（§3.3）。
- 隐私说明要更新的内容：可以配置多个服务商；获取模型列表与检测协议也会向服务商发请求，检测和测试会用模型发很短的请求（产生少量费用）；
  测试结果保存在本机；扩展不联网查第三方模型目录；代理跟随浏览器；Responses 协议不让服务商保存回答。

## 5. 性能

- 现有门槛都不放宽。侧边栏只多一个菜单组件，设置界面整个移出侧边栏包，侧边栏首屏不变或变小。
- `background.js` 新增 `@ai-sdk/openai`、`@ai-sdk/anthropic`、`@ai-sdk/google` 三个包，只引入各包 `/internal` 里的语言模型类
  （`OpenAIResponsesLanguageModel`、`AnthropicMessagesLanguageModel`、`GoogleLanguageModel`），不引入带全部工具与其他模型的工厂函数。
  实测（2026-12-21）：原来 213.7 kB gz；三个工厂函数 369 kB；只引入模型类 319 kB（Responses +44、Anthropic +30、Gemini +33）。
  owner 定为四种协议都做，预算从 220 kB 提到 330 kB。后台冷启动（`bench` 已有的"点图标到可输入，后台事先被停掉"）实测后写进 PR。
- `.size-limit.json` 加 `options.html` 的预算，数值第二阶段实测后由 owner 定。设置页不在侧边栏的冷启动路径上。
- 实测（2026-12-21，`pnpm size` 与 `pnpm bench`，基线是 7e3338c）：
  - 侧边栏首屏 63.2 → 70.7 kB gz。原因：设置页成为第二个 Solid 入口后，zod、Solid、i18n、llm 的设置模块拆成两个入口共用的 chunk
    （各自 gzip，压缩率变差），再加上模型菜单与新的设置 schema。侧边栏只从 `@sidesloth/llm/settings` 导入，网关、检测、列模型不进侧边栏；
    改之前是 76.2 kB。
  - `background.js` 213.7 → 322.8 kB gz（预算 330 kB）。
  - `options.html` 首屏脚本 73.3 kB gz，样式 4.1 kB gz；AI SDK 只在检测、获取、测试时懒加载。
  - bench 门槛全部通过。面板冷启动 P95 32.9 → 38.3 ms（门槛 300）；后台事先停掉时点图标到可输入：中位数 49.4 → 55.3 ms，
    P95 58.1 → 60.4 ms；后台冷启动后的首个命令中位数 38.9 → 42.1 ms；输入到绘制 P95 都是 32 ms。
- 设置页 0 轮询：状态只在用户点击检测、获取、测试时更新；侧边栏靠 `storage.onChanged`，不轮询。
- 换模型、调推理强度只写很小的 `model-choice`，不重写整份 `providers`。
- 模型多（几百个）时：模型列表默认显示"已启用"筛选（通常只有几个）；"全部"与"新增"视图会超过一屏，按 AGENTS.md 的规则虚拟化。

## 6. 要同步修改的文档

本计划 accepted 时一并修改，修改记在各自的变更记录里：

- [AGENTS.md](../../AGENTS.md)：当前实施的计划；仓库结构表里 `packages/llm` 一行（去掉"主模型 / 便宜模型"，改为"多个服务商与四种协议"）。
- [v1 设计](2026-12-16-v1-design.md) §3 第 8 条：模型网关"默认只打包 openai-compatible，其他按需加载；可配主模型 / 便宜模型"改为四种协议都打包、只用一个模型；
  §3 架构图里侧边栏的"设置"挪到设置页。
- [后台执行计划](2026-12-21-background-agent-runtime.md)：§1"不支持工具调用的模型"与 §3.2 的 `capabilities` 键、§3.7 在面板里"测试连接"，改为指向本计划。
- [代码规范](../code-standards.md)："UI"一节里"只在设置页'测试连接'时懒加载 AI SDK"改为设置页；依赖表的"模型层"写明四个 provider 包。
- [隐私说明](../privacy.md)：§4 列出的变化；"设置页提供'清除 key'"改为"可以删除每个 API Key"。
- 子系统参考在各阶段合并时更新：model-gateway（协议、请求整形、换 key、脱敏、检测与列模型、三个存储键、输出上限）、fixed-flows（去掉 `cheap` 档、
  上下文预算）、agent-runtime（推理内容与服务商状态的保存和回传）、sidepanel-chat（模型菜单、设置移出）、新增 settings-page 参考、
  perf-bench（后台包与设置页体积）。
- [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)：加入 magpie 的 MIT 声明（§1）。
- [计划索引](README.md) 加入本计划。

## 7. 路线图

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| 1 存储与网关 | §3.2 的三个键与删除旧键；网关的四种协议、请求整形、换 key、空 key、鉴权头、脱敏、推理强度与输出上限；Anthropic 的提示缓存、Responses 的 `store: false`、缓存命中统计；Agent 当前回合的推理内容与服务商状态的保存和回传（会话 schema 与 `projection`）；`listModels`、`detect`、`testModel`、`testKey`（地址推导、按协议挑试探模型、Gemini 列模型移植自 magpie）；去掉 `tier` 与 `cheapModel`（`summarize` 的分组也用同一个模型，仍两组并发）；core 的上下文预算；guarded fetch 与运行时的 origin；后台用 `model-choice` 执行；侧边栏的 `chat.ts` 改读新的键判断 Agent 是否可用；删掉 `SettingsView` 与齿轮按钮（第二阶段换成打开设置页） | 单测（假 `fetch`，录下的真实流式字节）：四种协议各一次问答和一次带工具的单步；Anthropic 开 thinking、DeepSeek 推理模式各两步带工具的 Agent 回合，第二步的请求带回第一步的 thinking 块 / `reasoning_content`，换了模型时不带；空 key 时不发鉴权头；Anthropic 协议在 `anthropic.com` 与其他站点上的鉴权头；换 key 的顺序、记住上次成功的 key、"全部失败按最后一次分类"、每次尝试单独计 25 秒；请求头不覆盖鉴权头；`extraBody` 合并与非法 JSON 拒绝；推理强度只在 §3.3 规定的调用里传，输出上限按协议与推理能力的规则；Anthropic 与 Gemini 的缓存命中读得出；脱敏覆盖多把 key 与请求头的值；列模型的分页与字段读取（三种列表形式、Gemini 的前缀与过滤）；检测的地址推导（裸域名、带版本号的路径、`…/anthropic`、完整端点）、404 或网页时补 `/v1` 再试、每种协议挑自己的试探模型、每种协议用自己的流式请求确认；guarded fetch 拒绝不属于这个服务商的 origin 和未授权的 origin；`selected` 失效时的提示；上下文窗口只调低预算；旧键被删除；旧会话里带 `tier` 的调用记录仍能读出。`pnpm size` 与后台冷启动的实测数字写进 PR |
| 2 设置页 | `options` 入口；模型服务页全部内容与参数抽屉；草稿与保存、外部变化提示；`model-choice` 与 `provider-status` 的写入；授权；对话与数据页与后台放行 `clear`；齿轮按钮打开设置页；`beforeunload`；窄窗口；i18n（en 与 zh_CN） | 组件测试：草稿与保存条、"使用的模型"和推理强度立即生效且不出现保存条、三个并发测试结果都写进 `provider-status`、重新获取的比较规则（新增、列表中已无、删除）、手动添加的模型不被删除、删除服务商清掉 `model-choice` 与状态里的项、额外请求体校验、新服务商的保存条件。后台：`options.html#/data` 发来的 `clear` 被接受，其他命令被拒绝。E2E（测试构建，本地假服务商同时提供 Chat Completions 与 Anthropic）：添加服务商、检测、获取、测试、保存，回到侧边栏能用它回答；齿轮打开设置页，已打开时切过去 |
| 3 侧边栏模型菜单 | 模型菜单与推理强度；Agent 开关按有效能力；没有模型时的提示；监听三个键 | 组件测试：菜单分组与标记、键盘打开时焦点在选中项、方向键与 Esc、换到不支持工具的模型时切回问答、推理强度写入后按钮文字更新、设置页改了模型后菜单更新。E2E：菜单换模型后下一条回答用新模型（假服务商记录收到的模型 ID）。现有门槛全部通过，侧边栏包体积写进 PR |

三个阶段共用一个分支和一个 PR，分阶段验收，按[开发工作流](../workflow.md)走。PR 里写明对照了 read-frog 与 magpie 的哪些做法。
第一阶段删掉侧边栏的设置界面后、第二阶段完成前，没有界面能配置服务商，测试与 bench 直接写存储。扩展还没上架，这可以接受。

**要改的测试与工具**：

- `packages/llm`：`gateway.test.ts`（`tier`、`cheapModel`）、`testing.ts`（假模型）、`errors` 的脱敏测试。
- `packages/core`：断言 `cheap` 档的总结测试、`agent.test.ts`（推理内容与服务商状态只在同一模型的当前回合传回）。
- `apps/extension`：`settings.test.ts`（旧结构、"站点变了清 key"、`capabilities`）、`SettingsView.test.tsx`（移到设置页）、`chat.test.ts`、
  `chat-store.test.ts`、`chat-schema`（`tier` 改为可选；接受 reasoning part 与 `callProviderMetadata`）、`execute.test.ts`、`runtime.test.ts`、
  `background.test.ts`（来源核对）。
- E2E：`settings.spec.ts`（改测设置页）、`chat.spec.ts` 与 `provider.ts`（写入旧 `settings` 键的夹具）；假服务商加 Anthropic 接口。
- bench：`bench/perf/stream.ts` 与种子数据（写新的键，否则冷启动场景是"未配置"，门槛会空过）；`bench/eval/main.ts` 与 `agent.ts`（评测的服务商配置读法）。

**手动清单新增**：真实服务商各测一次（OpenAI 兼容的国内服务商，其中一个地址带版本号路径如智谱 `…/api/paas/v4`；一个同时提供 OpenAI 与
Anthropic 接口的中转；Gemini；本机 Ollama）；两把 key 中第一把失效时自动换第二把；推理模型选 High 后回答没有被截断；Anthropic 协议开
推理强度跑一次多步 Agent；Gemini 开推理强度时 thinking token 是否计入输出上限（§3.3）；Chrome 与 Edge 上齿轮打开设置页。

## 参考

- 原型：[2026-12-21-model-providers.html](../design/prototypes/2026-12-21-model-providers.html)。
- read-frog（`references/read-frog`，v1.70.0，GPL-3.0，只借鉴设计）：`src/entrypoints/options/`（设置页结构、hash 路由）、
  `src/utils/atoms/config.ts`（写入队列、读最新值再合并、用版本号防止旧通知覆盖新值）、`src/entrypoints/sidepanel/chat/chat-model-menu.tsx`
  （模型菜单、推理强度、`useFocusCheckedRowOnKeyboardOpen`、所选模型失效时显示"需要重新选择"）、`src/utils/chat/context.ts`
  （`stripProviderState` 与 `contextFingerprint`：服务商状态只发回同一个模型）、`src/entrypoints/background/chat/model.ts`
  （`ANTHROPIC_AUTOMATIC_CACHE`）。它的 `src/utils/navigation.ts` 的 `openOptionsPage` 每次新开标签页，不能作为"已打开就切过去"的依据。
- magpie（`../magpie`，MIT，可移植）：`internal/provider/detect.go`（`DetectBase`、`detectModel`）、`internal/provider/test.go`
  （`missingV1`、`AuthHeaders`、`isClaude`）、`internal/provider/notapi.go`（`servedPage`）、`internal/catalog/gemini_list.go`（`FetchGemini`）、
  `internal/provider/provider.go`（`openAIModel`）；界面：`internal/gui/assets/app.js` 的 `drawEditor`（每种协议各存一个地址）、`detectAPIs`
  （四种协议的检测与"采用"）、`addFormModels` 与 `renderModels`（获取、勾选、测试状态点、右键测试）、`modelsheet.js`（模型参数单独成层）。
- AI SDK 7.1.5 包内文档：`docs/03-ai-sdk-core/26-reasoning.mdx`（顶层 `reasoning` 参数与各 provider 的换算）；
  `@ai-sdk/provider-utils` 的 `loadApiKey`（字符串直接返回；没有 key 也没有 `process` 时抛错）。
- AI SDK provider 包源码（装的是与 `ai` 7.1.5 共用 `@ai-sdk/provider-utils` 5.0.92 的版本：`@ai-sdk/anthropic` 4.0.120、`@ai-sdk/google` 4.0.139、
  `@ai-sdk/openai` 4.0.134；更新的版本依赖 5.0.97，会在后台包里多打一份 provider-utils）：
  Anthropic 的 `resolveAnthropicReasoningConfig` 与 `max_tokens` 计算；Google 的 `resolveThinkingConfig` 与缺签名时的
  `skip_thought_signature_validator`；`@ai-sdk/openai-compatible` 3.0.105 回传 `reasoning_content` 的条件。
- Chrome 文档：`permissions` 里不能设为可选的权限（含 `proxy`）；`proxy` 权限的安装提示；`chrome.proxy` 的 PAC 脚本只能按网址和域名分流；
  Service Worker 的 fetch 30 秒限制。

## 未决问题

| 问题 | 出处 | 谁来定 |
| --- | --- | --- |
| `options.html` 的体积预算（实测首屏脚本 73.3 kB gz，样式 4.1 kB gz，见 §5） | §5 | owner |
| Gemini 的 thinking token 是否计入 `maxOutputTokens`（目前按计入处理、放开上限，见 §3.3） | §3.3 | 手动清单实测 |

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-27 | `llm/model-picker`：本条取代 §1、§3 中固定三档、必须采用检测结果及只读上游列表的约定。四种 API 可直接单选，检测只提示，点选使用正确地址；手填、列表和旧模型按 magpie 的供应商、别名、跨渠道投票与同族规则补齐全名、模态、推理和实际可选档位。工具以明确测试、服务商声明和目录为据；不把普通文本当工具。模型按厂商分组，设置与侧栏统一控件。 | owner（要求复刻 magpie 能力识别并开始实施） |
| 2026-12-21 | 初稿 | 待 owner 同意 |
| 2026-12-21 | 按独立检视修订：推理强度改用 AI SDK 的 `reasoning` 参数，去掉手写换算与对应的未决问题；规定哪些调用带推理强度以及输出上限；检测改为每种协议用自己的请求确认，列模型只用来找模型，补上试探模型的来源；没有 key 时传空串并由包装层删鉴权头；写明各协议存的地址形式与规范化；模型选择与推理强度拆到 `model-choice` 键、立即生效，`providers` 只由设置页写；`provider-status` 用串行写入队列；脱敏覆盖多把 key 与请求头；上下文窗口也调低问答预算，写明 core 接口变化；`prefs` 加推理能力；`tier` 在会话 schema 里改为可选；后台来源核对按 origin 加 pathname；运行时按实际地址记录 origin；补全要改的测试清单与阶段之间的过渡 | 待 owner 同意 |
| 2026-12-21 | 对照源码第二次检视后修订：补上 Agent 多步时推理内容与服务商状态的保存和回传（只发回同一模型的当前回合）；输出上限改为按协议（Anthropic 的推理预算由 SDK 加在上限之上，不放开），推理能力为"支持"时默认档也放开，关掉对应的未决问题，改为 Gemini 待实测；去掉 `info.maxOutput`、图片输入能力、API Key 排序，检测结果不再保存进 `provider-status`；地址推导改用 magpie 的规则（带版本号的路径原样用，404 或网页时补 `/v1` 再试），每种协议挑自己的试探模型，检测与测试用流式；Anthropic 协议在非官方站点两种鉴权头都发；换 key 与超时的嵌套顺序；Anthropic 提示缓存、Responses `store: false`、缓存命中统计；列模型三种列表形式与 Gemini 的过滤；`api.openai.com` 默认 Responses；模型列表的虚拟化规则；回答元数据记显示名称；参考实现的许可证：read-frog 只借鉴设计，magpie 可移植并写进 THIRD_PARTY_NOTICES.md | owner 同意（2026-12-21 会话中） |
| 2026-12-21 | 开始实现，分支 `llm/multi-provider-settings` | owner 同意（2026-12-21 会话中，要求实现本计划） |
| 2026-12-21 | 后台包体积：只引入 provider 包 `/internal` 的模型类，预算 220 kB 提到 330 kB（§5，关掉对应的未决问题）；provider 包改用与 `ai` 7.1.5 共用 provider-utils 的版本 | owner 同意（2026-12-21 会话中） |
| 2026-12-21 | 第一阶段实现中的调整：provider 包的模型类不读 `apiKey`，鉴权头全由包装层设置（§3.3 第 1 步）；缓存命中先读原始字段，Chat Completions 不用 SDK 的统一值（它在服务商没说时是 0）；Responses 按推理能力发 `forceReasoning`（SDK 不让不认识的模型 ID 推理）；Gemini 先按 thinking token 计入上限处理，未决问题改为手动清单实测；评测脚本的 `SIDESLOTH_EVAL_CHEAP_MODEL` 换成 `SIDESLOTH_EVAL_PROTOCOL` | owner 同意（2026-12-21 会话中） |
| 2026-12-21 | 侧边栏首屏 63.2 → 70.7 kB gz 由 owner 接受（§5，原写"不变或变小"）；设置页实现中的取舍见[设置页参考](../subsystems/settings-page.md) | owner 同意（2026-12-21 会话中） |
| 2026-12-21 | §3.3 的"界面不显示 reasoning part"改为由[展示 Agent 的动作](2026-12-21-agent-activity-display.md)决定；回传给模型的规则不变 | owner 同意（2026-12-21 会话中，要求写新计划展示思考） |
| 2026-12-22 | §3.3“之前的回合一律去掉”由[省 token](2026-12-22-prompt-cache.md) §3.5 取代：同一模型的之前各轮也传回推理内容 | owner |
| 2026-12-22 | §2“以后做”里的图片输入与能力标记由[加号菜单：网页、截图与文件](2026-12-22-composer-attachments.md)实现 | owner |
