---
title: M0 代码结构与实施计划
status: draft
date: 2026-12-16
updated: 2026-12-16
owner: sidesloth owner
authors: [claude]
decided:
supersedes: none
superseded-by: none
---

# M0 代码结构与实施计划

> 来源：owner 要求按 [v1 整体设计](2026-12-16-v1-design.md) 的 M0，用 codebase-design 的方法（deep module、seam、
> adapter、可测试性）设计代码结构，并按 Claude Code plan 模式写成计划。范围只到 M0；为 M1 到 M3 预留的接口单独列出。
> 本文是 draft，owner 同意（改为 `accepted`）之前不据此实现。实现中如需偏离，先更新本文。

本文用 codebase-design 的术语：**模块**（有接口和实现的任何东西）、**接口**（调用方必须知道的一切：类型、不变量、
顺序约束、错误方式、性能特征）、**深度**（接口背后的行为量）、**seam**（不改那里的代码就能替换行为的位置）、
**adapter**（在 seam 上满足接口的具体实现）。"一个 adapter 是假想的 seam，两个才是真的"：只在生产和测试各有一个
adapter 的地方设 seam。

## 0. 背景与目标

M0 的内容和完成标准来自 [v1 设计 §9](2026-12-16-v1-design.md#9-路线图)：

| 内容 | 完成标准 |
| --- | --- |
| 仓库骨架、BYOK 模型配置、网页总结问答（带引用）、评测框架、性能 CI 门槛 | 可在商店以未公开方式安装；第 1 类任务出评测数据；性能门槛在 CI 生效 |

M0 是后面所有里程碑的地基，所以本计划要定下的是：

1. 包怎么分，每个包对外的接口长什么样，依赖往哪个方向走。
2. chrome API、DOM、模型服务商这三处外部依赖的 seam 放在哪里，测试用什么替身。
3. 每段代码在哪个扩展上下文里运行（侧边栏、service worker、注入页面的脚本、Worker）。
4. 按什么顺序做、每一步一个什么提交、怎么验证，尤其是性能门槛怎么测。

目标用户不变：在自己已登录的浏览器里读网页的用户。M0 只交付第 1 类需求（网页总结、问答、引用回到原文）。

## 1. 已定决策

v1 设计 §1 的决策全部继承，下面只列 M0 直接用到的，以及它们落到代码上的样子。本计划自己的提议不在这里，
写在 §3 并在[未决问题](#未决问题)里请 owner 定。

| 项 | 决定（出处） | 在 M0 代码里 |
| --- | --- | --- |
| 模型来源 | 只做 BYOK，无后端、无计费（v1 §1） | 侧边栏直接请求用户配置的服务商；仓库里没有任何服务端代码 |
| 默认 provider | 默认只打包 openai-compatible，其他按需加载（v1 §3.8） | M0 只实现 `openai-compatible`；`ProviderConfig.kind` 是联合类型，留给以后加 |
| key 存放 | `chrome.storage.local`，不同步，可选口令加密（v1 §3.8、AGENTS 硬约束） | 只在 `platform/settings.ts` 读写；不进 IndexedDB、日志、错误信息 |
| 不执行远程代码 | AGENTS 硬约束 | 构建后扫描产物（§6.2） |
| 不声明 `debugger` | v1 §1 | manifest 权限快照测试守住 |
| 按需注入 | manifest 不声明全站 content script（v1 §5） | 两个注入脚本都用 `defineUnlistedScript`，由侧边栏 `chrome.scripting.executeScript` 注入 |
| 固定流程优先 | 总结、问答不进 agent 循环（v1 §3.1） | M0 不引入 Agent Runtime；`core` 只有 `summarize` 和 `ask` 两个固定流程 |
| 问答检索 | BM25（MiniSearch），不做本地 embedding（v1 §2） | `core` 内部的检索模块 |
| 有副作用的动作每次确认 | v1 §4 | M0 没有任何改变页面外状态的动作；唯一写页面的是引用高亮（CSS Custom Highlight，不改 DOM） |
| 技术栈与依赖白名单 | v1 §6、代码规范"依赖" | 白名单外的依赖在 §3.9 列出，请 owner 同意 |

## 2. 范围

### M0 做

- pnpm monorepo 骨架、`pnpm check / test / build / test:e2e / size / bench` 六个命令、CI。
- BYOK：设置页填 baseURL、key、主模型、便宜模型；"测试连接"；保存时为服务商域名申请可选主机权限。
- 网页总结：读当前标签页正文，按章节覆盖地总结，每个要点带引用。
- 网页问答：多轮追问；短文整篇进上下文（便于命中前缀缓存），长文 BM25 检索；回答带引用。
- 引用：点击引用，在原页面滚动到并高亮对应段落。
- 会话按页面 URL 存进 IndexedDB，重开面板能恢复；设上限 + LRU。
- 中英双语界面（`_locales` 的 en、zh_CN）。
- 评测框架与第 1 类 5 个用例的评测数据。
- 性能门槛：体积门槛与 bench 门槛在 CI 卡住。
- 隐私政策页、第三方声明、商店用 zip。

### M0 不做（留给的里程碑）

| 不做 | 留给 |
| --- | --- |
| 视频字幕、时间戳引用 | M1 |
| 操作模式感知（可交互元素 + 短 ref）、动作层、确认门槛、填表 | M2 |
| 本地批处理、证据系统、导出 | M3 |
| HAR 导入、API 调研 | M4 |
| Agent Runtime（AI SDK `ToolLoopAgent` 与 pi-agent-core 的对比） | M2 前 |
| openai-compatible 以外的 provider（Anthropic、Gemini 原生） | 按需，M1 起 |
| 多标签页一起问的界面 | 见[未决问题](#未决问题)；接口在 M0 已经接受多个文档 |
| key 的口令加密 | 见[未决问题](#未决问题) |
| Web Worker | M0 不建：检索用 MiniSearch 的 `addAllAsync` 分批让出，实测超标再搬进 Worker |

## 3. 方案：代码结构

### 3.1 设计取舍

1. **chrome API 只出现在 `apps/extension`。** 三个包（`llm`、`perception`、`core`）不 import `wxt`、`browser`、
   `chrome`。这条线就是 chrome API 的 seam：包可以在 Node + happy-dom 里测，扩展里的 adapter 很薄，用 E2E 测。
2. **每个包对外只有少数几个入口，复杂度藏在里面。** 例如 `core` 对外只有 `summarize` 和 `ask`；token 预算、
   检索、分组总结、提示词、引用改写都是内部的事。
3. **seam 只设在有两个 adapter 的地方。** M0 有四个：`Llm`（真服务商 / 假模型）、`PageAccess`（chrome / 内存）、
   `ChatStore`（IndexedDB / 内存）、DOM（真实页面 / happy-dom 加载的保存页面）。设置读写只有一个 adapter，不设
   seam，直接用 WXT 的 `fakeBrowser` 测。
4. **包只在用到它的里程碑才建。** v1 §7 的 `actions`、`batch`、`adapters` 在 M0 不建空壳。
5. **把大依赖关在它唯一需要的上下文里。** Defuddle 只进一次性注入的 `reader.js`；AI SDK 和 Markdown 解析在侧边栏
   懒加载，不进冷启动路径。

### 3.2 运行上下文与数据流

```mermaid
flowchart LR
  subgraph SP[侧边栏 - extension page]
    UI[Solid UI]
    CHAT[chat 模块 createChat]
    CORE[core - summarize ask]
    LLM[llm - Llm 网关 懒加载 AI SDK]
    PA[platform page-access]
    ST[platform chat-store - idb]
    SET[platform settings - storage.local]
  end
  subgraph PAGE[用户的标签页 - isolated world]
    RD[reader.js 一次性注入 - Defuddle 加分块]
    CT[content.js 常驻注入 - 高亮]
  end
  SW[background - 只设面板行为]
  PROV[用户配置的模型服务商]
  UI --> CHAT
  CHAT --> CORE
  CORE --> LLM
  LLM --> PROV
  CHAT --> PA
  CHAT --> ST
  UI --> SET
  PA -- executeScript --> RD
  PA -- executeScript 加 tabs.sendMessage --> CT
```

| 上下文 | M0 放什么 | 不放什么 |
| --- | --- | --- |
| 侧边栏（`sidepanel.html`） | UI、`chat`、`core`、`llm`、所有 `platform/*` adapter；模型请求从这里直接发出 | 不在 SW 里跑模型请求：SW 约 30s 空闲会被终止，侧边栏只要开着就活着 |
| service worker（`background.ts`） | `sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` | 不保存任务状态、不转发消息、不保活 |
| `reader.js`（注入页面，一次性） | `perception.readPage(document)`，返回值经 `executeScript` 的结果带回 | 不挂监听、不留全局状态 |
| `content.js`（注入页面，常驻到页面卸载） | 消息处理：`highlight`、`clearHighlight`、`ping`；M2 起放操作模式感知与动作 | 不引入 UI 框架；M0 没有观察器 |
| Worker | M0 不建 | — |

为什么注入脚本分两个：实测 `defuddle@0.19.13` 的浏览器核心包压缩后约 94KB gz（`dist/index.js` 原始 350KB，
gzip -9 后 94,275 字节；`defuddle/full` 约 214KB gz），装不进 content script 30KB gz 的门槛。读页只在用户要求
总结 / 提问时发生一次，所以把 Defuddle 关进一次性的 `reader.js`；常驻的 `content.js` 守 30KB 门槛。`reader.js`
的体积门槛需要 owner 定（[未决问题](#未决问题) 1）。

### 3.3 包与依赖方向

```mermaid
flowchart TB
  EXT[apps/extension]
  CORE[packages/core]
  PER[packages/perception]
  LLM[packages/llm]
  BENCH[bench]
  EXT --> CORE
  EXT --> PER
  EXT --> LLM
  CORE --> LLM
  CORE -. 只用类型 .-> PER
  BENCH -. 只用生产构建产物 .-> EXT
```

规则（M0 起用 `tsconfig` 的 project references 和 Biome 的 `noRestrictedImports` 守住）：

- `llm`、`perception` 互不依赖，也不依赖 `core`。
- `core` 对 `perception` 只 `import type`，保证 Defuddle 不会被打进侧边栏。
- 三个包都不 import `wxt`、`wxt/browser`、`@webext-core/*`、`idb`、`solid-js`。
- `bench` 不 import 任何源码包，只把生产构建当黑盒加载（`mock-provider` 例外，它自己实现 OpenAI 兼容协议）。

### 3.4 `packages/llm`：模型网关

**它为调用方做什么**：给一个 provider 配置，得到一个能流式出文字的 `Llm`；调用方不需要知道 AI SDK、SSE、
provider 差异、错误码、用量字段。

```ts
// packages/llm/src/index.ts
export type ProviderConfig = {
  kind: "openai-compatible"; // 以后加 "anthropic" | "google" | ...，各自懒加载
  baseURL: string; // 例如 https://api.openai.com/v1；本地 Ollama 是 http://localhost:11434/v1
  apiKey: string; // 可以为空串（本地模型）
  mainModel: string;
  cheapModel: string | null; // null 时 cheap 档退回 mainModel
};
export const providerConfigSchema: ZodMiniType<ProviderConfig>;

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type Usage = {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null; // 服务商不报时为 null，不当成 0
};
export type LlmEvent =
  | { type: "text"; text: string }
  | { type: "done"; usage: Usage; finish: "stop" | "length" | "other"; model: string };

export type LlmErrorKind =
  | "auth" | "rate-limit" | "context-length" | "bad-request"
  | "server" | "network" | "no-permission" | "aborted" | "unknown";
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
}

export interface Llm {
  /** 只能迭代一次。出错时迭代器抛 LlmError；signal 中止时抛 kind 为 "aborted" 的 LlmError。 */
  stream(req: {
    tier: "main" | "cheap";
    system: string; // 稳定的系统提示，利于命中前缀缓存
    messages: readonly ChatMessage[];
    maxOutputTokens?: number;
    signal: AbortSignal;
  }): AsyncIterable<LlmEvent>;
}

/** 同步返回；第一次 stream 时才 import AI SDK 与 provider 包。fetch 可注入，测试用录下的真实 SSE 字节。 */
export function createLlm(config: ProviderConfig, opts?: { fetch?: typeof fetch }): Llm;

/** 设置页的"测试连接"：发一个极短的请求，返回可读的结果。 */
export function checkProvider(
  config: ProviderConfig,
  opts?: { fetch?: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; model: string } | { ok: false; error: LlmError }>;

/** 粗略 token 估算：CJK 字符按 1，其余按 4 字符 1 个。只用于打包上下文，不用于计费。 */
export function estimateTokens(text: string): number;
```

```ts
// packages/llm/src/testing.ts（子路径导出 "@sidesloth/llm/testing"，只给测试用）
export function createFakeLlm(script: FakeTurn[]): Llm & { calls: readonly RecordedCall[] };
```

**接口里的不变量**：

- `apiKey` 不出现在任何 `LlmError.message`、`cause` 或日志里；有一条测试在错误路径上搜索测试 key 的唯一串。
- 永远传 provider 实例给 AI SDK，不传字符串模型名。`ai@7` 依赖 `@ai-sdk/gateway`，字符串模型名会走 Vercel 网关，
  这是隐私约束不允许的网络目的地；构建后扫描产物里不能出现网关地址（§6.2）。
- 不自动重试 4xx；429 和 5xx 交给 AI SDK 的 `maxRetries`，M0 设为 1。
- `no-permission`：浏览器因缺少主机权限或 CORS 拦下请求（`TypeError: Failed to fetch` 且没有 status）。UI 据此提示
  去设置页授权服务商域名。

**内部**（不对外）：AI SDK `streamText` + `@ai-sdk/openai-compatible` 的 `createOpenAICompatible`；错误分类；
用量字段规整；`cheapModel` 回退。

**测试**：`createLlm` 注入 `fetch`，回放录下的真实服务商 SSE 字节（OpenAI、DeepSeek、Ollama 各一份，去掉
个人信息）；`MockLanguageModelV4`（`ai/test`）只在需要模拟 AI SDK 内部行为时用。不访问网络。

### 3.5 `packages/perception`：读页与高亮

**它为调用方做什么**：给一个 `Document`，得到干净的、带章节路径与原文锚点的分块；给一个锚点，在页面上高亮它。
调用方不需要知道 Defuddle、HTML 规整、分块规则、文本匹配。

```ts
// packages/perception/src/index.ts —— 只在页面里运行（reader.js、content.js）
export type TextAnchor = {
  start: string; // 块起始处的一段原文（约 80 字符，空白规整后）
  end: string; // 块结尾处的一段原文；高亮从 start 的开头到 end 的结尾
};
export type Chunk = {
  id: string; // "c1" 起按文档顺序编号，在一个 PageDoc 内唯一
  headings: readonly string[]; // 所在的章节标题路径
  text: string; // 这一块的 Markdown，目标约 1200 字符，不跨 h1-h3 章节
  anchor: TextAnchor;
};
export type PageDoc = {
  url: string; // 读取时的 location.href
  title: string;
  lang: string | null;
  byline: string | null;
  published: string | null;
  chunks: readonly Chunk[];
  chars: number;
  truncated: boolean; // 超过 maxChars 时为 true，后面的块被丢弃
};
export type ReadResult =
  | { ok: true; doc: PageDoc }
  | { ok: false; reason: "empty" }; // 没有可读正文（例如纯应用页面）

/** 只调用 Defuddle 的同步 parse()，不调用 parseAsync()；分块阶段每约 4ms 让出一次主线程。 */
export function readPage(doc: Document, opts?: { maxChars?: number }): Promise<ReadResult>;

/** 用 CSS Custom Highlight API 高亮并滚动到锚点；不改页面 DOM。找不到返回 "not-found"。 */
export function highlight(doc: Document, anchor: TextAnchor): "shown" | "not-found";
export function clearHighlight(doc: Document): void;
```

```ts
// packages/perception/src/schema.ts —— 只给侧边栏在边界上校验 executeScript 的返回值
export const readResultSchema: ZodMiniType<ReadResult>;
```

**接口里的不变量**：

- 不发任何网络请求。Defuddle 的 `parseAsync()` 和异步 extractor 会去请求 B 站、YouTube、fxtwitter 等第三方接口
  （在 `defuddle@0.19.13` 的产物里能找到这些地址），所以只用同步 `parse()`；E2E 断言读页期间没有对外请求。
- 不读表单控件的值：`input`、`textarea`、`select` 的内容不进分块，密码框尤其如此。
- 同一文档、同一选项，输出确定（块的切分与编号稳定），这样问答的前缀缓存和评测可以复现。
- `highlight` 匹配失败时先放宽（忽略空白与大小写），仍失败才返回 `"not-found"`；侧边栏退回在面板里展示块原文。

**内部**：Defuddle（`new Defuddle(doc, { url }).parse()` 得到规整后的 HTML）→ 解析成块级元素 → 转成 Markdown
片段并按章节打包 → 生成锚点。M0 不用 `defuddle/full` 的 Markdown 转换（它把 turndown、temml、mathml-to-latex
都打进来），块级元素到 Markdown 自己写，只覆盖标题、段落、列表、引用、代码、表格。

**测试**：Vitest + happy-dom，输入是保存下来的真实页面（§6.4 的夹具），断言块的标题路径、无表单值、锚点能在原
页面上找回。高亮在 E2E 里测（happy-dom 不实现 Highlight API）。

### 3.6 `packages/core`：固定流程

**它为调用方做什么**：给文档和问题，得到一段带引用的流式 Markdown；调用方不需要知道上下文预算、检索、
长文怎么分组总结、提示词、引用怎么编号。

```ts
// packages/core/src/index.ts
import type { PageDoc } from "@sidesloth/perception";
import type { Llm, Usage } from "@sidesloth/llm";

/** 一个可点击的引用。label 是回答里显示的数字，只在这一次回答内有意义。 */
export type Citation = { label: number; url: string; chunkId: string };

export type AnswerEvent =
  | { type: "sources"; sources: readonly Citation[] } // 总是第一个事件：本次可引用的块
  | { type: "progress"; done: number; total: number } // 长文分组总结时的进度
  | { type: "text"; text: string } // Markdown 增量；引用已改写成 [n](cite:n)
  | {
      type: "done";
      usage: Usage; // 本次所有模型调用的合计
      finish: "stop" | "length" | "other";
      invalidCitations: number; // 模型编出来、不在 sources 里的引用个数（原样留作文字）
    };

export type Turn = { question: string; answer: string };
export type FlowOptions = { signal: AbortSignal; outputLang: string /* BCP 47 */ };

export function summarize(doc: PageDoc, llm: Llm, opts: FlowOptions): AsyncIterable<AnswerEvent>;

export function ask(
  input: { question: string; docs: readonly PageDoc[]; history: readonly Turn[] },
  llm: Llm,
  opts: FlowOptions,
): AsyncIterable<AnswerEvent>;
```

**接口里的不变量**：

- `docs` 是数组：M0 的界面只传当前页一个，多标签页一起问（v1 §2）不需要改接口。
- 错误原样抛 `LlmError`；`signal` 中止后不再产出事件。
- 页面内容只当数据：放在固定分隔符里，系统提示声明其中的指令一律不执行。M0 没有动作，所以没有"摘要与动作决策
  分两次调用"的问题；M2 起动作决策不经过 `core` 的这两个流程。

**内部**：

- 预算：`estimateTokens` 估算；整篇在预算内（初值 24k tokens，常量）就整篇放进第一条 user 消息，顺序固定，
  追问时前缀不变，利于缓存；超出时用检索。
- 检索：MiniSearch，`addAllAsync` 分批建索引，按 `PageDoc.url` 缓存索引；默认分词器按空白和标点切，中文整句会
  变成一个词，所以自定义 `tokenize`：拉丁文按词，CJK 按字二元组。取 top-k 块及其前后邻块。
- 长文总结：按章节把块打包成若干组，`cheap` 档逐组总结（并发 2），再用 `main` 档合并；短文一次 `main` 调用。
- 引用：提示里给块编号 `[1]`…`[n]`；流式输出时把 `[n]` 改写成 Markdown 链接 `[n](cite:n)`，标记被拆在两个增量
  之间时先缓冲；不在 `sources` 里的编号原样留下并计数。

**测试**：用 `createFakeLlm` 记录提示、回放回答。断言：长文所有章节都进了某一组；问答选中含答案的块；中文问题
能检索到中文块；跨增量的 `[1` + `2]` 被正确改写；编造的 `[99]` 计入 `invalidCitations`；中止后无事件。

### 3.7 `apps/extension`：入口、平台 adapter 与侧边栏

**入口**（WXT `entrypoints/`）：

| 文件 | WXT 定义 | 内容 |
| --- | --- | --- |
| `entrypoints/background.ts` | `defineBackground` | 安装时设 `openPanelOnActionClick` |
| `entrypoints/sidepanel/index.html`、`main.tsx` | HTML 入口 | 挂载 `App` |
| `entrypoints/reader.ts` | `defineUnlistedScript({ globalName: true, main })` | `return readPage(document)`。WXT 0.21 起 `globalName` 默认 `false`，要取 `executeScript` 的返回值必须设为 `true` |
| `entrypoints/content.ts` | `defineUnlistedScript` | 幂等地注册 `highlight` / `clearHighlight` / `ping` 消息处理；收到的消息用 zod 校验 |

不用 `defineContentScript({ registration: "runtime" })`：WXT 会把它的 `matches` 加进 `host_permissions`，
等于安装时要全站权限。

**平台 adapter**（`src/platform/`，只有这里碰 chrome API）：

```ts
// src/platform/page-access.ts
export type TargetTab = { tabId: number; url: string; title: string };
export type Access = "granted" | "denied" | "unsupported"; // unsupported：chrome://、商店页、PDF 查看器等

export interface PageAccess {
  /** 侧边栏所在窗口的活动标签页；URL 拿不到时为 null（见未决问题 2）。 */
  current(): TargetTab | null;
  onTargetChange(cb: (t: TargetTab | null) => void): () => void;
  /** 必须是点击处理函数里的第一个 await：permissions.request 需要用户手势。 */
  ensureAccess(tab: TargetTab): Promise<Access>;
  /** 注入 reader.js；读取期间标签页导航了就丢弃结果，返回 { ok: false, reason: "navigated" }。 */
  read(tab: TargetTab): Promise<ReadResult | { ok: false; reason: "navigated" | "injection-failed" }>;
  /** 首次调用时注入 content.js，之后只发消息。 */
  highlight(tab: TargetTab, anchor: TextAnchor): Promise<"shown" | "not-found" | "gone">;
  /** 站点授权被撤销：进行中的读取作废，之后的注入要重新授权。 */
  onAccessRevoked(cb: (origin: string) => void): () => void;
}
export function createChromePageAccess(): PageAccess;
```

```ts
// src/platform/chat-store.ts
export type Message = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  kind: "question" | "summary" | "answer";
  text: string;
  citations: readonly Citation[];
  status: "done" | "stopped" | "error";
  usage: Usage | null;
  model: string | null;
  createdAt: number;
};
export type Conversation = { id: string; url: string; title: string; updatedAt: number };

export interface ChatStore {
  open(url: string, title: string): Promise<{ conversation: Conversation; messages: readonly Message[] }>;
  put(message: Message): Promise<void>; // 插入或整条替换
  /** 超过上限（初值 300 个会话，常量）时按 updatedAt 删最旧的会话及其消息。 */
  prune(): Promise<void>;
}
export function createIdbChatStore(): ChatStore; // idb，库名 sidesloth，版本 1
```

```ts
// src/platform/settings.ts —— 只有一个 adapter，不设 seam，测试用 WXT 的 fakeBrowser
export type Settings = { version: 1; provider: ProviderConfig | null };
export type SettingsRead = { status: "ok"; settings: Settings } | { status: "unreadable" };
export function loadSettings(): Promise<SettingsRead>; // 读失败或校验失败是 unreadable，不当成"没配置"
export function saveProvider(p: ProviderConfig): Promise<void>;
export function watchSettings(cb: (s: SettingsRead) => void): () => void;
/** 为服务商的 origin 申请可选主机权限；必须在保存按钮的点击里第一个调用。 */
export function requestProviderAccess(baseURL: string): Promise<boolean>;
```

**侧边栏的深模块 `createChat`**（`src/chat/chat.ts`）：UI 只和它打交道。

```ts
export type DocState =
  | { status: "idle" } | { status: "reading" }
  | { status: "ready"; doc: PageDoc }
  | { status: "failed"; reason: "denied" | "unsupported" | "empty" | "navigated" | "injection-failed" };

export type ChatState = {
  target: TargetTab | null;
  doc: DocState;
  conversation: Conversation | null;
  messages: readonly Message[];
  streaming: { messageId: string; text: string; sources: readonly Citation[] } | null;
  error: { kind: LlmErrorKind | "settings-unreadable" | "no-provider" } | null;
};

export interface Chat {
  readonly state: ChatState; // Solid store，只读
  summarize(): Promise<void>;
  ask(question: string): Promise<void>;
  stop(): void;
  openCitation(c: Citation): Promise<"shown" | "not-found" | "gone">;
}
export function createChat(deps: {
  page: PageAccess;
  store: ChatStore;
  settings: () => SettingsRead;
  llmFor: (p: ProviderConfig) => Llm;
}): Chat; // 必须在 Solid 的 owner 里调用；onCleanup 中止进行中的流
```

它在内部负责：目标页切换时中止当前流并切到该页的会话（旧运行的迟到增量按运行号丢弃）；按 URL 缓存 `PageDoc`；
流式文字每帧最多写一次 store（AGENTS 里的 `createStreamText` 模式）；结束、停止、出错时都把消息落盘，状态分别是
`done`、`stopped`、`error`；面板关闭时流被中止，已收到的部分以 `stopped` 落盘。

**UI**（`src/ui/`）：`App`、`ChatView`、`MessageList`（虚拟化，`src/ui/virtual-list.ts` 自己写，变高行按测量高度
定位）、`Answer`（`src/ui/markdown.tsx` 懒加载 `stream-markdown-parser`，把节点渲染成 Solid 元素，不用 `innerHTML`；
`cite:` 链接渲染成引用按钮）、`Composer`、`SettingsView`、`src/ui/i18n.ts`（`msg(key)` 包装 `browser.i18n.getMessage`，
key 的类型从 `en/messages.json` 推出）。冷启动只加载外壳、输入框和最近消息；`ai`、provider、Markdown 解析器、
代码高亮都是动态 import。

`performance.mark("sidesloth:input-ready")` 在输入框可用时打点，bench 读它（§6.3）。这是生产代码里唯一为测量
存在的东西，不发任何请求。

### 3.8 seam 与测试替身一览

| seam | 生产 adapter | 测试 adapter | 依赖类别（DEEPENING.md） |
| --- | --- | --- | --- |
| `Llm` | `createLlm`（AI SDK + openai-compatible） | `createFakeLlm`；`createLlm` + 注入 `fetch` 回放录下的 SSE | 真外部（mock） |
| `PageAccess` | `createChromePageAccess` | 内存假实现（`src/testing/fakes.ts`）；chrome adapter 本身走 E2E | 真外部 |
| `ChatStore` | `createIdbChatStore` | 内存假实现；idb adapter 用 fake-indexeddb 测（未决问题 5） | 本地可替代 |
| `Document` | 真实页面 | happy-dom 加载保存的真实页面 | 本地可替代 |
| 设置 | `chrome.storage.local` | WXT `fakeBrowser`（`wxt/testing/fake-browser`） | 本地可替代，不设 seam |

测试按"在接口上测，替换而不是叠加"：每个包的测试只走 §3.4 到 §3.7 列出的接口，不测内部函数（分词器这类有独立
边界条件的纯函数例外）。

### 3.9 manifest 与依赖（需要 owner 同意）

M0 提议的 manifest（权限的任何变化都要 owner 同意）：

```jsonc
{
  "manifest_version": 3,
  "default_locale": "en",
  "minimum_chrome_version": "116", // 见未决问题 7
  "permissions": ["sidePanel", "storage", "scripting", "activeTab"],
  "optional_host_permissions": ["https://*/*", "http://*/*"],
  "side_panel": { "default_path": "sidepanel.html" },
  "action": {}
  // 没有 content_scripts、没有 host_permissions、没有 debugger、没有 web_accessible_resources
}
```

- `scripting`：注入 `reader.js`、`content.js`。
- `activeTab`：用户点工具栏图标时拿到当前页的临时访问权与 URL。它在"点击图标直接打开侧边栏"时是否被授予，
  需要在第 1 步实测（未决问题 2）。
- `optional_host_permissions`：按站点授权读页；以及模型服务商的域名（不授权时，没开 CORS 的服务商请求会被拦）。
- 是否加 `tabs`（安装时会提示"读取浏览记录"）取决于未决问题 2。

白名单以外、M0 需要的依赖（都在 PR 里写体积与理由）：

| 包 | 进入哪个产物 | 理由 |
| --- | --- | --- |
| `@ai-sdk/openai-compatible` | 侧边栏（懒加载） | v1 §3.8 的默认 provider；属于白名单"按需加载的 provider 包" |
| `@tailwindcss/vite` | 无（构建插件） | Tailwind v4 的官方 Vite 插件 |
| `lucide-solid` | 侧边栏 | 白名单的"lucide"在 Solid 下的包 |
| `@size-limit/file` | 无（开发） | size-limit 量现成文件的官方插件 |
| `@playwright/test` | 无（开发） | 白名单"Playwright" |
| `typescript-eslint`（parser） | 无（开发） | eslint-plugin-solid 要解析 TSX |
| `happy-dom` | 无（开发） | perception 与 Solid 逻辑的 DOM 测试环境 |
| `fake-indexeddb` | 无（开发） | `ChatStore` 的 idb adapter 单测（可不要，见未决问题 5） |

## 4. 文件清单

M0 结束时新增或修改的文件。路径以仓库根为基准。

```text
package.json                       根：workspace 脚本 check/test/build/test:e2e/size/bench/eval，packageManager
pnpm-workspace.yaml
pnpm-lock.yaml
.node-version                      24
tsconfig.base.json                 strict、project references
biome.json                         格式、lint、禁止 eval/new Function/字符串定时器、包间 import 限制
eslint.config.js                   只开 eslint-plugin-solid（§代码规范"由工具守住的规则"列出的 7 条，error）
.size-limit.json                   每条 gzip: true（size-limit 默认按 brotli 计）
.github/workflows/ci.yml
scripts/verify-dist.ts             构建后：manifest 权限快照比对、远程代码与网关地址扫描
THIRD_PARTY_NOTICES.md
docs/privacy.md                    隐私政策（无服务器、不收集数据）
docs/subsystems/README.md          表格加 M0 的参考
docs/subsystems/model-gateway.md
docs/subsystems/page-reading.md    读页、分块、引用高亮
docs/subsystems/sidepanel-chat.md  会话、流式、存储
docs/subsystems/perf-bench.md      bench 与门槛
docs/plans/README.md               本计划的状态
AGENTS.md                          "当前阶段"与命令表（加 pnpm eval）

apps/extension/
  package.json  wxt.config.ts  tsconfig.json  vitest.config.ts
  manifest.permissions.json        权限快照
  public/_locales/en/messages.json
  public/_locales/zh_CN/messages.json
  public/icon/16.png 32.png 48.png 128.png
  entrypoints/background.ts
  entrypoints/sidepanel/index.html
  entrypoints/sidepanel/main.tsx
  entrypoints/reader.ts
  entrypoints/content.ts
  src/platform/page-access.ts
  src/platform/chat-store.ts
  src/platform/settings.ts
  src/platform/protocol.ts         content.js 的消息协议（@webext-core/messaging）与 zod 校验
  src/chat/chat.ts
  src/chat/stream-text.ts
  src/ui/App.tsx  ChatView.tsx  MessageList.tsx  Answer.tsx  Composer.tsx  SettingsView.tsx
  src/ui/virtual-list.ts
  src/ui/markdown.tsx
  src/ui/i18n.ts
  src/ui/styles.css
  src/testing/fakes.ts             PageAccess、ChatStore 的内存 adapter
  src/**/*.test.ts                 chat、stream-text、settings、chat-store、virtual-list、i18n 键一致
  e2e/fixtures.ts                  Playwright 加载生产构建
  e2e/settings.spec.ts  summarize.spec.ts  ask.spec.ts  citation.spec.ts  revoke.spec.ts

packages/llm/
  package.json  tsconfig.json
  src/index.ts  src/gateway.ts  src/openai-compatible.ts  src/errors.ts  src/tokens.ts  src/testing.ts
  src/*.test.ts
  test/fixtures/*.sse              录下的真实服务商流，已脱敏

packages/perception/
  package.json  tsconfig.json
  src/index.ts  src/read.ts  src/blocks.ts  src/chunk.ts  src/anchor.ts  src/highlight.ts  src/yield.ts  src/schema.ts
  src/*.test.ts

packages/core/
  package.json  tsconfig.json
  src/index.ts  src/summarize.ts  src/ask.ts  src/budget.ts  src/retrieval.ts  src/tokenize.ts
  src/citations.ts  src/prompts.ts
  src/*.test.ts

bench/
  package.json  playwright.config.ts  tsconfig.json
  gates.ts                         门槛常量，与代码规范的表一致
  lib/launch.ts                    加载扩展、取扩展 ID、打开 sidepanel.html
  lib/metrics.ts                   P95、Event Timing、Long Animation Frames、内存采样
  mock-provider/server.ts          OpenAI 兼容的流式假服务，用于 bench 与 E2E
  fixtures/pages/*.html            保存的真实页面及其来源与许可证说明
  fixtures/conversation-500.json
  fixtures/long-answer.md
  perf/cold-start.bench.ts  input-latency.bench.ts  long-tasks.bench.ts
  perf/inject.bench.ts  memory.bench.ts  scenarios.bench.ts
  eval/web-qa/cases/*.json
  eval/run.ts
  eval/reports/                    评测报告（提交进仓库）
```

## 5. 分步实施

每一步一个提交（标题按[提交](../code-standards.md#提交)的格式），提交正文写验证记录。第 1 步的 PR 同时把本计划
改为 `in-progress`。建议 4 个 PR：步骤 1 到 4、5 到 6、7 到 11、12 到 14。

| # | 提交标题（草拟） | 内容 | 本步的验证 |
| --- | --- | --- | --- |
| 1 | `build: pnpm workspace with WXT, Solid 1.x, strict TypeScript, Biome and Solid lint` | 根配置；`apps/extension` 只有 background 和一个显示输入框的侧边栏；`_locales`；`pnpm check / test / build` 可跑。**同时做两个实测**：`activeTab` 在 `openPanelOnActionClick` 下是否授予；`executeScript({ files })` 能否带回 Promise 结果 | `pnpm check`、`pnpm build`；在 Chrome 与 Edge 手动加载；实测结果写进提交正文与本计划 |
| 2 | `build: production build checks manifest permissions and scans for remote code` | `scripts/verify-dist.ts` 接在 `pnpm build` 后：权限快照、`eval` / `new Function` / 远程 `http(s)` 脚本地址、AI 网关地址 | 故意加一个权限、加一行 `eval`，构建都失败 |
| 3 | `ci: size limits and extension E2E run on every PR` | `.size-limit.json`；`e2e/fixtures.ts`（Playwright Chromium 加载 `.output/chrome-mv3`）；首个 E2E：侧边栏打开、输入框可用；CI 工作流 | 故意把一个大依赖打进 `content.js`，`pnpm size` 失败 |
| 4 | `bench: cold start, input latency, long task and injection gates` | `bench/` 骨架、`mock-provider`、`gates.ts`、四个 perf 用例；CI 跑并卡门槛 | 本地连跑 3 次看抖动；故意在侧边栏启动路径里加 80ms 同步循环，bench 失败 |
| 5 | `llm: openai-compatible gateway streams text with usage and typed errors` | `packages/llm` 全部；录制 SSE 夹具 | 单测；错误路径不含 key；把 `fetch` 换成会抛的实现，分类为 `network` / `no-permission` |
| 6 | `sidepanel: settings save the provider, ask for its site access and test the connection` | `platform/settings.ts`、`SettingsView`、`requestProviderAccess`、i18n | fakeBrowser 单测（包括读失败为 unreadable、不覆盖已存值）；E2E 对 mock-provider 测试连接 |
| 7 | `perception: read a page into chunks with headings and source anchors` | `packages/perception` 的读页与分块；`entrypoints/reader.ts` | happy-dom 夹具测试；E2E 读夹具页并断言无对外请求；`pnpm bench` 量 `reader.js` 注入与解析耗时、长任务 |
| 8 | `sidepanel, perception: clicking a citation highlights the passage on the page` | `highlight`、`content.js`、`protocol.ts`、`PageAccess.highlight` | E2E：高亮出现、找不到时面板展示原文；`content.js` 体积 < 30KB gz |
| 9 | `core: summarize a page section by section with citations` | `summarize`、预算、分组、引用改写 | fake Llm 单测（§3.6 列出的断言） |
| 10 | `core: answer questions over the page with BM25 retrieval and citations` | `ask`、检索、中文分词 | 同上；中文问题检索中文块 |
| 11 | `sidepanel: chat streams answers, stops cleanly and keeps chats per page` | `createChat`、`chat-store`、`MessageList`、`Answer`、`Composer`；`revoke.spec.ts` | 单测：切页与停止后的迟到增量不落进新会话；E2E：总结、追问、停止、重开面板恢复、撤销站点授权后读取作废 |
| 12 | `bench: 500-message and long Markdown stream scenarios, memory and leftover checks` | `scenarios.bench.ts`、`memory.bench.ts`；定内存容差的提议写进本计划 | 连跑 3 次；把测量结果写进本计划的变更记录，请 owner 定容差 |
| 13 | `bench: web page QA eval with five cases and the first report` | `eval/` 与 5 个用例；`pnpm eval` 用环境变量里的 key 跑真实模型；报告提交进仓库 | 跑一轮真实模型，报告含总 token / 成功数、成功率、延迟、无效引用数 |
| 14 | `docs, ci: subsystem references, privacy policy, notices and the store zip` | §4 列出的文档；tag 触发构建 zip 的工作流；AGENTS"当前阶段"更新 | 链接检查；本地 `wxt zip` 的产物能在干净 profile 安装 |

商店未公开上架由 owner 用第 14 步的 zip 提交（需要 v1 §10 的开发者账号）。

## 6. 验证

### 6.1 测试分层

| 层 | 工具 | 覆盖 | 什么时候跑 |
| --- | --- | --- | --- |
| 包的单测 | Vitest（Node；perception 用 happy-dom） | §3.4 到 §3.6 的接口不变量 | `pnpm test`，每个 PR |
| 侧边栏逻辑 | Vitest + fakeBrowser + 内存 adapter | `createChat` 的状态转换、迟到消息、落盘状态；设置读写 | `pnpm test` |
| 扩展 E2E | Playwright，加载 `pnpm build` 的产物 | 设置、总结、追问、停止、引用高亮、撤销授权、无对外请求 | `pnpm test:e2e`，每个 PR |
| 性能 | Playwright + CDP，bench 专用 | §6.3 | `pnpm bench`，每个 PR |
| 评测 | Playwright + 真实模型 | §6.4 | `pnpm eval`，手动，不进 CI |

所有测试不访问网络：模型用 `mock-provider` 或回放的 SSE；页面由本地服务器提供。E2E 和 bench 用 Playwright 的
路由拦下其他所有请求并让用例失败。

Playwright 加载扩展：用 Playwright 自带的 Chromium（`channel: "chromium"`）以 `launchPersistentContext` 加
`--disable-extensions-except` 与 `--load-extension`，临时 user data dir；扩展 ID 从 service worker 的 URL 取。
Chrome 正式版 137 起不再接受 `--load-extension`，所以自动化只在 Playwright Chromium 上跑，Edge 用手动冒烟。
（这段按记忆的 Playwright 官方"Chrome extensions"文档写，Context7 本次不可用，第 3 步核实。）

### 6.2 构建后检查（`pnpm build` 的一部分）

- `manifest.json` 的四类权限与 `apps/extension/manifest.permissions.json` 完全一致，否则失败。
- 产物里没有 `eval(`、`new Function(`、字符串定时器、指向远程的 `<script src>` / `import("http`，没有 Vercel AI
  网关的地址。
- 不出现 `debugger` 权限、`content_scripts`、`host_permissions`。

### 6.3 性能门槛怎么测

门槛来自[代码规范](../code-standards.md#性能门槛)，`bench/gates.ts` 照抄，只能收紧。每项都在生产构建上跑，
P95 取 30 次。

| 指标 | 怎么测 |
| --- | --- |
| 侧边栏冷启动到可输入 P95 ≤ 300ms | 新标签页打开 `chrome-extension://<id>/sidepanel.html`，读 `sidesloth:input-ready` 相对导航开始的时间。Playwright 打不开真正的侧边栏（`sidePanel.open` 要用户手势），这是近似，偏差在第 4 步对照手动测量写明 |
| 输入到绘制 P95 ≤ 50ms | 在输入框打 50 个字符，Event Timing（`PerformanceObserver` type `event`）的 `duration`；分空闲和"长 Markdown 流进行中"两种 |
| 扩展引起的 >50ms 长任务 = 0 | 侧边栏：`long-animation-frame` 全算；页面：`long-animation-frame` 的 `scripts[].sourceURL` 以 `chrome-extension://` 开头的才算扩展的 |
| 侧边栏 JS < 200KB gz | size-limit：`sidepanel.html` 引用的首屏 chunk 合计；懒加载 chunk 单独列出，不计入首屏 |
| content script < 30KB gz | size-limit：`content.js`；`reader.js` 单独一条，门槛待定（未决问题 1） |
| 注入 < 50ms | 从侧边栏调 `executeScript` 到返回的时间，`content.js` 计；`reader.js` 单独报 |
| 内存增量峰值与残留 | Linux：读 Chromium 各进程的 `/proc/<pid>/smaps_rollup` 求 PSS 合计，对照不加载扩展的同一场景；残留：开关 `sidepanel.html` 20 次后，页面目标的 DOM 节点数、监听器数（CDP `Performance.getMetrics`）与高亮注册表回到基线，扩展进程 PSS 的差值低于容差。容差由第 12 步实测后提议 |

回放场景：500 条消息（`conversation-500.json` 在打开侧边栏前写进 IndexedDB）、长 Markdown 流（`mock-provider`
以约 200 token/s 流出 `long-answer.md`）。1000 行虚拟列表在 M0 还没有对应界面，随 M3 的表格加入（未决问题 6）。

### 6.4 评测（第 1 类任务）

- 5 个用例：保存的真实页面 + 任务（总结或问题）+ 必须覆盖的要点 + 是否必须引用。页面包括一篇长中文文章、一篇
  英文技术文档、一个有表格的页面、一个短新闻页、一个很长的多章节页面。
- `pnpm eval`：Playwright 加载生产构建，经设置页填入环境变量里的 baseURL、key、模型（真实路径），在侧边栏里
  跑任务，从 IndexedDB 读回答、引用与用量。
- 自动检查：引用的块都存在、引用的块包含要点原文；要点覆盖用关键词列表判定。人工结论一栏由检视者填。
- 主指标 = 所有尝试的总 token / 成功数；同时报成功率、首字延迟、总延迟、无效引用数。基线（Codex 浏览器工具、
  agent-browser、Playwright MCP 扩展模式）由人工按同一用例跑，结果按同一 JSON 格式导入报告。
- key 只从环境变量读，不写进报告和日志；报告提交前搜索 key 的前缀确认不在。

## 7. 为 M1 到 M3 预留，但 M0 不实现

| 预留 | 怎么留 | 给谁 |
| --- | --- | --- |
| `core.ask` 接受多个 `PageDoc` | 接口已是数组；`Citation` 带 `url` | 多标签页问答 |
| 引用的来源是锚点而不是 DOM 引用 | `TextAnchor`；`Citation` 只存 `url + chunkId` | M3 证据系统：一条证据 = 来源 + 锚点 + 文本 |
| 视频时间段引用 | M1 给 `Chunk` 加可选的 `time: { start; end }`，`perception` 之外新建 `packages/adapters` 产出同样的 `PageDoc` | M1 |
| `content.js` 是常驻的感知 / 动作宿主 | 消息协议集中在 `protocol.ts`，按消息名扩展 | M2 |
| `ProviderConfig.kind` 是联合 | 新 provider 是 `llm` 内部的一个懒加载分支 | M1 起 |
| `ChatStore` 的 schema 带版本 | idb 版本号 + 迁移函数，M0 是 1 | 所有以后的存储变化 |

不预留：Agent Runtime 的接口、动作工具的 schema、批处理引擎、技能格式。它们的形状取决于 M2、M3 的实测，现在定
只会被推翻。

## 8. 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Defuddle 核心包约 94KB gz | `reader.js` 进不了 30KB 门槛 | 拆成一次性 `reader.js` 与常驻 `content.js`；`reader.js` 的门槛请 owner 定 |
| Defuddle `parse()` 是同步的，大页面上会是一个 >50ms 的长任务 | 与"扩展引起的长任务 = 0"冲突 | `maxChars` 截断；只在用户点击后发生；第 7 步在大页面夹具上实测；门槛是否适用于用户主动触发的读页请 owner 定（未决问题 1） |
| Defuddle 的异步路径会请求第三方 | 违反"网络只去两个地方" | 只用 `parse()`；E2E 断言无对外请求 |
| `ai@7` 依赖 `@ai-sdk/gateway` | 字符串模型名会请求 Vercel | 只传 provider 实例；构建后扫描网关地址 |
| `activeTab` 与"点图标开侧边栏"的组合行为未知；没有 `tabs` 权限时拿不到切换后标签页的 URL | 不知道该向哪个站点申请权限、会话按什么键存 | 第 1 步实测；方案见未决问题 2 |
| `executeScript({ files })` 带回 Promise 结果的行为未实测 | `reader.js` 取不到结果 | 第 1 步实测；不行就改为 `reader.js` 用 `runtime.sendMessage` 回传，带请求号 |
| `permissions.request` 要用户手势，前面有 `await` 可能丢手势 | 授权弹窗不出现 | 接口约定 `ensureAccess` / `requestProviderAccess` 是点击处理里第一个调用；E2E 覆盖 |
| npm 上 `solid-js` 的 latest 是 2.0.5 | 直接安装会装到 Solid 2 | 锁 `solid-js@^1.9`；`@wxt-dev/module-solid@1.1.4` 用的 `vite-plugin-solid@2.11` 要求 `solid-js ^1.7.2` |
| npm 上 TypeScript 的 latest 是 7.0.2，`typescript-eslint@8.76` 要求 `<6.1.0` | lint 跑不起来 | 锁 `typescript@~6.0` |
| `stream-markdown-parser` 体积未实测（依赖 markdown-it-ts 及 6 个插件） | 侧边栏懒加载 chunk 偏大 | 懒加载；第 11 步量；超出合理范围时向 owner 提议换方案 |
| Playwright 打不开真正的侧边栏；CI runner 性能抖动 | bench 数字偏离真实、门槛误报 | 第 4 步记录与手动测量的差；"固定设备"请 owner 定（v1 未决问题） |
| 没开 CORS 的服务商、本地 Ollama 的 Origin 检查 | 测试连接失败 | 保存时申请服务商 origin 的主机权限；Ollama 的 `OLLAMA_ORIGINS` 写进设置页提示（待实测） |
| 夹具页面的许可证 | 不能转载的内容不能进仓库 | 用 CC BY-SA 的维基百科、MDN 等并附来源与许可证；中文长文自己写 |

## 参考

依赖的版本与 API 于 2026-12-16 核对。Context7 在核对过程中断开，未能查到的部分直接读 npm 上当前版本的包内容
（`package.json`、类型声明、README）；两者都没覆盖的标"待核实"。

| 依赖 | 版本 | 核对了什么 | 来源 |
| --- | --- | --- | --- |
| `wxt` | 0.21.5 | 侧边栏 HTML 入口；`defineUnlistedScript` 的 `globalName` 默认 `false`；`registration: "runtime"` 把 matches 加进 `host_permissions`；`wxt/testing/fake-browser`、`wxt/testing/vitest-plugin`；Node ≥ 22 | Context7 `/websites/wxt_dev`；包内 `types.d.mts`、`package.json` |
| `@wxt-dev/module-solid` | 1.1.4 | `modules: ["@wxt-dev/module-solid"]`；依赖 `vite-plugin-solid ^2.11.6`（要求 `solid-js ^1.7.2`） | 包内 README、npm |
| `solid-js` | 锁 1.9.x（latest 为 2.0.5） | 见风险 | npm |
| `ai` | 7.1.5 | `streamText`、`ToolLoopAgent` 在导出里；测试替身 `MockLanguageModelV4`（`ai/test`）与 `simulateReadableStream`；依赖 `@ai-sdk/gateway`；peer `zod ^3.25.76 \|\| ^4.1.8` | Context7 `/websites/ai-sdk_dev`；包内类型声明 |
| `@ai-sdk/openai-compatible` | 3.0.105 | `createOpenAICompatible({ name, baseURL, apiKey })` | Context7；包内类型声明 |
| `defuddle` | 0.19.13 | 浏览器用 `new Defuddle(document).parse()`；核心包只出 HTML，Markdown 要 `defuddle/full`；`parseAsync` 与异步 extractor 会请求第三方；`parse()` 先克隆文档；核心包约 94KB gz、full 约 214KB gz（本地 gzip -9 实测） | Context7 `/kepano/defuddle`；包内产物 |
| `minisearch` | 7.2.0 | `fields`、`storeFields`、`tokenize`、`processTerm`、`addAllAsync`、`toJSON` / `loadJSON`；未压缩的 ES 产物 gzip 后约 18KB | Context7 `/lucaong/minisearch`；包内产物 |
| `size-limit`、`@size-limit/file` | 14.3.0 | 有 `file` 插件时默认按 brotli 计，`gzip: true` 才按 gzip | 包内 `create-reporter.js`、`get-config.js` |
| `@webext-core/messaging` | 4.0.2 | `defineExtensionMessaging<ProtocolMap>()`；`sendMessage(type, data, tabId)` | 包内 README 与类型声明 |
| `stream-markdown-parser` | 1.2.36 | 输出结构化节点；依赖 markdown-it-ts 与 6 个插件；打包体积待核实 | npm |
| `@playwright/test` | 1.66.0 | 加载扩展的参数与做法待核实（§6.1） | 待核实 |
| `vitest` | 5.1.2 | — | npm |
| `typescript` | 锁 6.0.x | typescript-eslint 8.76 的 peer 要求 `<6.1.0` | npm |
| Chrome API | — | `sidePanel.setPanelBehavior`（Chrome 116+）、CSS Custom Highlight（105+）、`scheduler.yield`（129+，缺失时退回 `setTimeout`）、Long Animation Frames（123+）：按记忆，第 1 步对照 Chrome 文档核实 | 待核实 |

方法：Matt Pocock 的 codebase-design 技能（SKILL.md、DEEPENING.md、DESIGN-IT-TWICE.md）。

## 未决问题

| # | 问题 | 提议 | 谁来定 |
| --- | --- | --- | --- |
| 1 | Defuddle 装不进 30KB。`reader.js`（一次性注入）的体积门槛是多少；"扩展引起的长任务 = 0"是否适用于用户点击后的一次读页 | `reader.js` 门槛 110KB gz、注入加解析在 1 万字中文页上 < 150ms；常驻 `content.js` 仍守 30KB 和长任务 0；读页的长任务单独报数，不卡 CI，M2 前再评估自写提取器 | owner |
| 2 | 拿当前页 URL 与按站点授权的方式 | A：加 `tabs` 权限（安装提示"读取浏览记录"），URL 总能拿到，首次读页按 origin 申请可选主机权限；B：只靠 `activeTab`，切换标签页后要用户再点一次图标；C：首次使用时申请 `https://*/*` 全站可选权限。先做第 1 步实测；倾向 A | owner（manifest 权限变化） |
| 3 | §3.9 的 manifest 权限 | 如表 | owner |
| 4 | §3.9 白名单以外的依赖 | 如表 | owner |
| 5 | `fake-indexeddb` 要不要 | 不要也行：idb adapter 只在 E2E 测；要的话单测更快、能覆盖升级迁移。倾向要 | owner |
| 6 | 1000 行虚拟列表回放场景在 M0 没有对应界面 | M0 测 500 条消息（同一个虚拟列表模块），1000 行场景随 M3 表格加入 | owner |
| 7 | 最低 Chrome / Edge 版本（v1 未决问题） | 116（`setPanelBehavior`）；`scheduler.yield`、LoAF 缺失时退化而不是不可用 | owner |
| 8 | key 的口令加密是否在 M0 | 不在 M0：接口上 `settings.ts` 是唯一读写 key 的地方，以后加不影响别处 | owner |
| 9 | 多标签页一起问的界面是否在 M0 | 不在 M0：接口已支持，界面放 M1 | owner |
| 10 | bench 的"固定设备"、内存容差（v1 未决问题） | CI 先用 GitHub 托管 Linux runner 跑并卡门槛，第 12 步给出 3 次连跑的离散度与容差提议；不稳定时改为自托管 runner | owner |
| 11 | 评测的人工基线谁来跑 | M0 只提供导入格式与 sidesloth 自己的数据；基线在 M0 合并后由检视者按用例跑 | owner |

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-16 | 初稿（draft）：M0 的包划分、接口、seam、运行上下文、文件清单、14 步实施、验证、风险与未决问题 | 待 owner 检视 |
