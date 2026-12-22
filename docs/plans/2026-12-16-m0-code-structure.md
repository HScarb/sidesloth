---
title: M0 代码结构与实施计划
status: in-progress
date: 2026-12-16
updated: 2026-12-22
owner: sidesloth owner
authors: [claude]
decided: 2026-12-16
supersedes: none
superseded-by: none
---

# M0 代码结构与实施计划

> 来源：owner 要求按 [v1 整体设计](2026-12-16-v1-design.md) 的 M0，用 codebase-design 的方法（deep module、seam、
> adapter、可测试性）设计代码结构，并按 Claude Code plan 模式写成计划；初稿经 claude 与 gpt 检视后由 claude 汇总
> 修订（见[变更记录](#变更记录)）。范围只到 M0，单列为 M1 到 M3 预留的接口。owner 已同意本计划。
> 实现中如需偏离，先更新本文并取得 owner 同意。
>
> 进度（2026-12-20）：17 个提交全部完成；真实模型评测已完成（[报告](../../bench/eval/reports/2026-12-20-real.md)，
> 8 轮通过 7 轮）。待办的验收项是商店未公开安装与 Chrome / Edge 真实点击的手动清单，见[变更记录](#变更记录)。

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
3. 每段代码在哪个扩展上下文里运行（侧边栏、service worker、按需注入页面的脚本）。
4. 按什么顺序做、每一步一个什么提交、怎么验证，尤其是授权路径、外发请求和性能门槛怎么测。

目标用户不变：在自己已登录的浏览器里读网页的用户。M0 只交付第 1 类需求（网页总结、问答、引用回到原文）。

## 1. 已定决策

### 1.1 继承自 v1 的决策

v1 设计 §1 的决策全部继承，下面只列 M0 直接用到的，以及它们落到代码上的样子。

| 项 | 决定（出处） | 在 M0 代码里 |
| --- | --- | --- |
| 模型来源 | 只做 BYOK，无后端、无计费（v1 §1） | 侧边栏直接请求用户配置的服务商；仓库里没有任何服务端代码 |
| 默认 provider | 默认只打包 openai-compatible，其他按需加载（v1 §3.8） | M0 只实现 `openai-compatible`；`ProviderConfig.kind` 是联合类型，留给以后加 |
| key 存放 | `chrome.storage.local`，不同步，可选口令加密（v1 §3.8、AGENTS 硬约束） | 只在 `platform/settings.ts` 读写；不进 IndexedDB、日志、错误信息；口令加密见 §1.2 |
| 不执行远程代码 | AGENTS 硬约束 | 构建后扫描产物（§6.2） |
| 不声明 `debugger` | v1 §1 | manifest 权限快照测试守住 |
| 按需注入 | manifest 不声明全站 content script（v1 §5） | M0 没有常驻注入；`reader.js`、`highlight.js` 都是 `defineUnlistedScript`，由侧边栏 `chrome.scripting.executeScript` 按需注入 |
| 固定流程优先 | 总结、问答不进 agent 循环（v1 §3.1） | M0 不引入 Agent Runtime；`core` 只有 `summarize` 和 `ask` 两个固定流程 |
| 问答检索 | BM25（MiniSearch），不做本地 embedding（v1 §2） | `core` 内部的检索模块 |
| 多 tab 一起问 | v1 §2 网页总结问答一行，第一版就做 | `core.ask` 接受多个文档；界面放 M1（§1.2） |
| 有副作用的动作每次确认 | v1 §4 | M0 没有任何改变页面外状态的动作；唯一写页面的是引用高亮（CSS Custom Highlight，不改 DOM） |
| 技术栈与依赖白名单 | v1 §6、代码规范"依赖" | 白名单外的依赖在 §3.10 列出，请 owner 同意 |

### 1.2 本计划的决定

| 项 | 决定 |
| --- | --- |
| 浏览器下限 | Chrome / Edge 116，逐项检查能力，缺少时降级，Edge 单独验证 |
| 白名单外依赖 | owner 同意 §3.10 表里的依赖；`@mozilla/readability` 按第 6 步对比结果于 2026-12-17 选定（claude 决定，owner 已授权），Defuddle 只留作 bench 对比的开发依赖 |
| 当前页 URL 与按站点授权 | 方案 A：加 `tabs` 权限，切换标签页后直接拿到 URL；首次读某站点时按 origin 申请可选主机权限（owner 于 2026-12-17 选定） |
| 打开侧边栏的方式 | 不用 `openPanelOnActionClick: true`，改为 `action.onClicked` 里调用 `sidePanel.open`（§3.2），理由见那一节 |
| 常驻注入 | M0 没有常驻 content script；读页与高亮都按需注入 |
| 消息列表 | 不自写虚拟列表：CSS `content-visibility: auto` 加 `contain-intrinsic-size`，默认只渲染最近 50 条，提供"加载更早"；bench 回放 500 条与 1000 条，超标再上虚拟列表 |
| 评测 | 在 Node 里直接跑 perception + core + 真实模型，不经过界面；界面路径由 E2E 加 mock-provider 覆盖（§6.5） |
| `ChatStore` | 只有 idb 一个实现，用 `fake-indexeddb` 测，不另写内存版 |
| key 口令加密 | M0 不做。设置页写明 key 以明文持久化在本机浏览器配置里的风险，并提供"清除 key" |
| 多 tab 一起问 | 界面放 M1；`ask` 接受多个文档的接口保留，这是 v1 §2 第一版范围里的功能，不是凭空预留 |
| bench 的固定设备 | 先用 GitHub 托管的 Linux runner，固定浏览器版本与输入；抖动太大就换自托管 runner |
| 内存与残留 | M0 只测量、出报告，不卡 CI；容差在有数据之后再提 |
| 评测基线 | 由独立检视者在相同条件下复核；本地回放和真实模型的结果分开报告 |
| 上下文预算 | 整篇放进上下文的阈值初值 24k tokens，是与模型无关的保守常量；M1 再按模型配置 |
| 便宜模型为空 | 长文分组总结也用主模型，成本更高；设置页写明 |

## 2. 范围

### M0 做

- pnpm monorepo 骨架、`pnpm check / test / build / test:e2e / size / bench` 六个命令，加只在本地跑的 `pnpm eval`；CI。
- BYOK：设置页填 baseURL、key、主模型、便宜模型；"测试连接"；保存时为服务商 origin 申请可选主机权限；"清除 key"。
- 网页总结：读当前标签页正文，先说结论，再按重要性列要点，每个要点带引用。
- 网页问答：多轮追问；短文整篇进上下文（便于命中前缀缓存），长文 BM25 检索；回答带引用。
- 引用：点击引用，在原页面滚动到并高亮对应段落；定位不了时在面板里展示摘录并说明原因。
- 会话按规范化后的页面 URL 存进 IndexedDB，流式过程中增量落盘，重开面板能恢复；设上限 + LRU。
- 中英双语界面（`_locales` 的 en、zh_CN）。
- 评测框架与第 1 类 5 个用例的评测数据。
- 性能门槛：体积门槛与 bench 门槛在 CI 卡住；内存只出报告。
- 隐私政策页、第三方声明、商店用 zip。

### M0 不做（留给的里程碑）

| 不做 | 留给 |
| --- | --- |
| 视频字幕、时间戳引用 | M1 |
| 多 tab 一起问的界面 | M1（接口 M0 已有） |
| 操作模式感知（可交互元素 + 短 ref）、动作层、确认门槛、填表、常驻 content script | M2 |
| 本地批处理、证据系统、导出 | M3 |
| HAR 导入、API 调研 | M4 |
| Agent Runtime（AI SDK `ToolLoopAgent` 与 pi-agent-core 的对比） | M2 前 |
| openai-compatible 以外的 provider（Anthropic、Gemini 原生） | 按需，M1 起 |
| key 的口令加密 | M0 之后 |
| 虚拟列表 | bench 超标时 |
| Web Worker | M0 不建：检索用 MiniSearch 的 `addAllAsync` 分批让出，实测超标再搬进 Worker |

## 3. 方案：代码结构

### 3.1 设计取舍

1. **chrome API 只出现在 `apps/extension`。** 三个包（`llm`、`perception`、`core`）不 import `wxt`、`browser`、
   `chrome`。这条线就是 chrome API 的 seam：包可以在 Node + happy-dom 里测，扩展里的 adapter 很薄，用 E2E 测。
2. **每个包对外只有少数几个入口，复杂度藏在里面。** 读页模块对外给出一份有上限的快照，内部处理范围限定、提取、
   分块；回答模块用同一份快照完成预算、检索、生成和引用校验；界面只消费当前任务的进度与结果。
3. **seam 只设在有两个 adapter 的地方。** M0 有三个：`Llm`（真服务商 / 假模型）、`PageAccess`（chrome / 内存）、
   DOM（真实页面 / happy-dom 加载的保存页面）。`ChatStore` 和设置读写只有一个 adapter，不设 seam：前者用
   `fake-indexeddb` 测，后者用 WXT 的 `fakeBrowser` 测。另有一个 `fetch` 注入点（§3.5），生产是带守卫的 fetch，
   测试是回放录下的 SSE 字节。
4. **包只在用到它的里程碑才建。** v1 §7 的 `actions`、`batch`、`adapters` 在 M0 不建空壳。
5. **把大依赖关在它唯一需要的上下文里。** 正文提取器只进按需注入的 `reader.js`；AI SDK 和 Markdown 解析在侧边栏
   懒加载，不进冷启动路径。拆包不等于豁免预算：按需脚本和单次读页的成本单独列预算（§6.3）。
6. **每个模块过一遍删除测试。** 删掉以后只少了一层转发的，合并到调用方。结果见 §3.9。

### 3.2 运行上下文、打开方式与授权

```mermaid
flowchart LR
  subgraph SP[侧边栏 - extension page]
    UI[Solid UI]
    CHAT[chat 模块 createChat]
    CORE[core - summarize ask]
    LLM[llm - Llm 网关 懒加载 AI SDK]
    GF[platform guarded-fetch]
    PA[platform page-access]
    ST[platform chat-store - idb]
    SET[platform settings - storage.local]
  end
  subgraph PAGE[用户的标签页 - isolated world]
    RD[reader.js 按需注入 - 提取加分块]
    HL[highlight.js 按需注入 - 高亮]
  end
  SW[background - 图标点击时打开面板]
  PROV[用户配置的模型服务商]
  UI --> CHAT
  CHAT --> CORE
  CORE --> LLM
  LLM --> GF
  GF --> PROV
  CHAT --> PA
  CHAT --> ST
  UI --> SET
  SW -- runtime 消息 --> PA
  PA -- executeScript --> RD
  PA -- executeScript 加 tabs.sendMessage --> HL
```

上图和下文记录 M0 的原方案。后续运行上下文以[后台执行计划 §3.1](2026-12-21-background-agent-runtime.md#31-分工)为准：

| 上下文 | M0 原分工 | 后台执行计划的分工 |
| --- | --- | --- |
| 侧边栏（`sidepanel.html`） | UI、读页与高亮、模型调用、会话读写 | 保留 UI、当前页读取与高亮、点击授权、设置与测试连接；只读会话，发命令并订阅回答 |
| service worker（`background.ts`） | 点击图标时打开面板并通知目标页变化 | 另负责总结、问答和 Agent 运行，按需读页、调用模型，唯一写入会话；只在执行时保活 |
| `reader.js`（按需注入，一次性） | `perception.readPage(document)`，结果经 `executeScript` 带回，不挂监听、不留正文 | 不变，面板与后台共用 |
| `highlight.js`（按需注入） | 向侧边栏开端口，面板关闭即清除高亮 | 改为接受面板按 `documentId` 发起的 `tabs.connect`，断开即清除高亮 |

**为什么不用 `openPanelOnActionClick: true`**：Chromium 的
[extension_action_runner.cc 第 110 到 155 行](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/extension_action_runner.cc#L110-L155)
在点击用于切换侧边栏时提前返回，跳过了这次点击的 activeTab 授权，结果是第一次点击能打开面板却读不到当前页。
所以改为普通的 `action.onClicked`（manifest 的 `action` 不设 `default_popup`）：这次点击照常授予 activeTab，
处理函数在用户手势内调用 `sidePanel.open({ tabId })`（Chrome 116+），之前不能有 `await`。面板打开后重新查询
活动页和授权状态；面板已开着时再点图标，SW 的消息让面板重新查询。

**从浏览器自带的侧栏菜单打开**：这时没有 activeTab。面板显示"没有权限读取此页"的状态，并给出"授权此站点"
按钮（按 origin 调 `permissions.request`）。浏览器没有给出 URL 时（极少见）改为提示点一次工具栏图标。

**当前页 URL 与按站点授权**：owner 于 2026-12-17 选定方案 A。manifest 加 `tabs`（安装时提示"读取浏览记录"），
切换标签页后直接拿到 URL；首次读某站点时按 origin 申请可选主机权限；点工具栏图标得到的 activeTab 仍可临时读当前页。

**第 1 步的授权实测**（结果写进本计划的变更记录）：用全新的浏览器配置、真实点击工具栏图标（不经 Playwright），覆盖
首次读取、从标签页 A 切到 B、面板开着时重复点击、两个窗口各开一个面板；用 `runtime.getContexts({ contextTypes:
["SIDE_PANEL"] })` 确认面板上下文存在；Chrome 与 Edge 各冒烟一次。用普通标签页打开 `sidepanel.html` 只能测界面，
而且它自己会变成活动页，不能用来验证授权，E2E 和 bench 都写明这个局限。

### 3.3 包与依赖方向

```mermaid
flowchart TB
  EXT[apps/extension]
  CORE[packages/core]
  PER[packages/perception]
  LLM[packages/llm]
  PERF[bench perf]
  EVAL[bench eval]
  EXT --> CORE
  EXT --> PER
  EXT --> LLM
  CORE --> LLM
  CORE -. 只用类型 .-> PER
  PERF -. 只用生产构建产物 .-> EXT
  EVAL --> CORE
  EVAL --> PER
  EVAL --> LLM
```

规则（M0 起用 `tsconfig` 的 project references 和 Biome 的 `noRestrictedImports` 守住）：

- `llm`、`perception` 互不依赖，也不依赖 `core`。
- `core` 对 `perception` 只 `import type`，保证提取器不会被打进侧边栏。
- 三个包都不 import `wxt`、`wxt/browser`、`@webext-core/*`、`idb`、`solid-js`。
- 注入脚本（`reader.ts`、`highlight.ts`）不 import `platform/settings.ts`、`wxt/utils/storage`，不碰 `storage`。
- `bench/perf` 不 import 任何源码包，只把生产构建当黑盒加载；`bench/eval` 在 Node 里直接调用三个包（§6.5）。
  `mock-provider` 自己实现 OpenAI 兼容协议，不 import 源码包。

### 3.4 `packages/perception`：读页与高亮

**它为调用方做什么**：给一个 `Document`，得到一份有上限的、带身份的快照：干净的分块，每块带章节路径和原文锚点；
给一个锚点，在页面上高亮它。调用方不需要知道提取器、范围限定、HTML 规整、分块规则、文本匹配。

```ts
// packages/perception/src/index.ts —— 只在页面里运行（reader.js、highlight.js）
export type TextAnchor = {
  start: string; // 块起始处的一段原文（约 80 字符，空白规整后）
  end: string; // 块结尾处的一段原文；高亮从 start 的开头到 end 的结尾
};
export type Chunk = {
  id: string; // "c1" 起按文档顺序编号，只在同一 snapshotId 内有意义
  headings: readonly string[]; // 所在的章节标题路径
  text: string; // 这一块的 Markdown，目标约 1200 字符，不跨 h1-h3 章节
  anchor: TextAnchor;
};
export type PageDoc = {
  snapshotId: string; // url 加全部块文本的内容哈希（FNV-1a 64 位，十六进制）；同一 URL 重载后内容变了就是另一个快照
  url: string; // 读取时的 location.href
  title: string;
  lang: string | null;
  byline: string | null;
  published: string | null;
  chunks: readonly Chunk[];
  chars: number;
  scope: "full" | "main-subtree" | "text-fallback"; // 大页面降级时说明读了哪部分
  truncated: boolean; // 超过 maxChars 时为 true，后面的块被丢弃
};
export type ReadResult =
  | { ok: true; doc: PageDoc }
  | { ok: false; reason: "empty" }; // 没有可读正文（例如纯应用页面）

export function readPage(doc: Document, opts?: { maxChars?: number }): Promise<ReadResult>;

/** 用 CSS Custom Highlight API 高亮并滚动到锚点；不改页面 DOM。 */
export function highlight(doc: Document, anchor: TextAnchor): "shown" | "not-found" | "ambiguous";
export function clearHighlight(doc: Document): void;
```

```ts
// packages/perception/src/schema.ts —— 只给侧边栏在边界上校验 executeScript 的返回值
export const readResultSchema: ZodMiniType<ReadResult>;
```

**接口里的不变量**：

- **先限定范围，再解析。** 解析前先用便宜的计数（元素数、`body.textContent` 长度）判断页面大小。超过阈值（初值
  1.5 万个元素或 30 万字符，常量，第 2 阶段实测后调整）时，不把整份文档交给提取器：有 `article`、`main` 或
  `[role=main]` 就只把这棵子树导入一个新文档再提取（`scope: "main-subtree"`；新文档没有样式表，按样式隐藏的
  元素可能留下）；没有就分段遍历文本节点、每约 4ms 让出一次（`scope: "text-fallback"`）。不能靠解析之后再截断
  来避免主线程卡顿：Defuddle 的 `parse()` 是同步的，会先克隆文档，还可能重试。
- **不发任何网络请求。** 如果最终用 Defuddle：只调用同步 `parse()`，并显式传 `useAsync: false`；不调用
  `parseAsync()`。它的异步 extractor 会请求 B 站、YouTube、fxtwitter 等第三方接口（在 `defuddle@0.19.13` 的产物里
  能找到这些地址）。E2E 断言读页期间对外请求为零。
- 不读表单控件的值：`input`、`textarea`、`select` 的内容不进分块，密码框尤其如此。
- 同一文档、同一选项，输出确定（块的切分、编号与 `snapshotId` 稳定），这样问答的前缀缓存和评测可以复现。
  `snapshotId` 不用 `crypto.subtle`：它只在安全上下文里有，`http:` 页面上拿不到。
- `highlight` 匹配失败时先放宽（忽略空白与大小写），仍失败返回 `"not-found"`；匹配到多处返回 `"ambiguous"`。

**内部**：范围限定 → 提取器（Mozilla Readability，第 6 步对比后选定，在文档克隆上运行）得到规整后的内容 → 解析成块级元素
→ 转成 Markdown 片段并按章节打包 → 生成锚点 → 计算 `snapshotId`。不用 `defuddle/full` 的 Markdown 转换（它把
turndown、temml、mathml-to-latex 都打进来），块级元素到 Markdown 自己写，只覆盖标题、段落、列表、引用、代码、
表格。

**提取器对比（第 6 步）**：同样 5 个夹具上比较 Defuddle 与 Mozilla Readability（Apache-2.0）的提取质量（要点
是否都在、噪声多少）、gz 体积、解析耗时。质量相当就用小的那个，结果写进本计划的变更记录。结果：两者 52 个要点
都没有漏，噪声相同，Readability 14.1 KB gz、Defuddle 91.9 KB gz，选 Readability（见变更记录 2026-12-17）。

**测试**：Vitest + happy-dom，输入是保存下来的真实页面（§6.5 的夹具），断言块的标题路径、无表单值、锚点能在原
页面上找回、同一页面两次读取 `snapshotId` 相同、改一个字就不同、超阈值页面走降级分支。高亮在 E2E 里测
（happy-dom 不实现 Highlight API）。

### 3.5 `packages/llm`：模型网关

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
  inputTokens: number | null; // 服务商不报时为 null，不当成 0
  outputTokens: number | null;
  cachedInputTokens: number | null;
};
export type LlmErrorKind =
  | "auth" | "rate-limit" | "timeout" | "context-length" | "bad-request"
  | "server" | "network" | "no-permission" | "unknown";
export type LlmError = { kind: LlmErrorKind; status: number | null; retryAfterMs: number | null; message: string };

/** 每次调用的记录：成功、失败、取消都有，评测和界面都用它。 */
export type CallRecord = {
  model: string; // 实际使用的模型
  tier: "main" | "cheap";
  outcome: "success" | "failed" | "cancelled";
  finish: "stop" | "length" | "other" | null;
  usage: Usage; // 失败的请求也记，拿不到就是 null
  firstTokenMs: number | null;
  totalMs: number;
  error: LlmError | null;
};

export type LlmEvent = { type: "text"; text: string } | { type: "end"; call: CallRecord };

export interface Llm {
  /**
   * 只能迭代一次。最后一个事件一定是 end，结果在 call.outcome 里区分成功、失败、取消；
   * 迭代器不为模型或网络错误抛异常。signal 中止后不再有 text 事件。
   */
  stream(req: {
    tier: "main" | "cheap";
    system: string; // 稳定的系统提示，利于命中前缀缓存
    messages: readonly ChatMessage[];
    maxOutputTokens?: number;
    signal: AbortSignal;
  }): AsyncIterable<LlmEvent>;
}

/** 同步返回；第一次 stream 时才 import AI SDK 与 provider 包。 */
export function createLlm(config: ProviderConfig, opts: { fetch: typeof fetch }): Llm;

/** 设置页的"测试连接"：发一个极短的请求。 */
export function checkProvider(
  config: ProviderConfig,
  opts: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; model: string } | { ok: false; error: LlmError }>;
```

```ts
// packages/llm/src/testing.ts（子路径导出 "@sidesloth/llm/testing"，只给测试用）
export function createFakeLlm(script: FakeTurn[]): Llm & { calls: readonly RecordedCall[] };
```

**接口里的不变量**：

- `fetch` 是必填的注入点。扩展里传 `platform/guarded-fetch.ts` 的守卫版本（下面），测试传回放录下 SSE 字节的
  假 fetch，评测传会记录并拦截意外目的地的 fetch。
- 用 AI SDK 的 `fullStream`，不只读 `textStream`：`fullStream` 里的错误、中止、结束部件都要处理，映射成
  `CallRecord.outcome`。
- 显式设置 `onError`，只把脱敏后的 `LlmError` 交给调用方，不用 AI SDK 默认的控制台输出。`apiKey` 不出现在任何
  `LlmError.message`、日志或测试快照里；有一条测试在错误路径上搜索测试 key 的唯一串。
- 重试有上限：AI SDK 的 `maxRetries` 设为 1，它会对 408、409、429 和 5xx 重试一次；仍失败时 408 映射为
  `timeout`，409 与 5xx 映射为 `server`，429 映射为 `rate-limit`（带 `retryAfterMs`）。其他 4xx 不重试。
- 请求用量：openai-compatible 显式请求流式用量（`createOpenAICompatible` 的 `includeUsage: true`，即
  `stream_options.include_usage`，第 8 步核实选项名）；服务商不返回就记为 null。
- 永远传 provider 实例给 AI SDK，不传字符串模型名：`ai@7` 静态依赖 `@ai-sdk/gateway`，字符串模型名会走 Vercel
  网关。这条由网络层断言保证（§6.2），不靠产物里的字符串扫描。
- `no-permission`：守卫 fetch 拒绝了请求，或浏览器因缺少主机权限 / CORS 拦下请求（`TypeError` 且没有 status）。
  UI 据此提示去设置页授权服务商 origin。

**`platform/guarded-fetch.ts`**（在扩展里，不在包里）：每次请求前核对目的地的 origin 等于用户保存的 baseURL 的
origin，并且 `permissions.contains` 确认该 origin 已授权；不满足就不发，返回 `no-permission`。这样即使服务商允许
CORS、扩展没被授权，请求也不会发出。所有请求带 `redirect: "error"`，重定向一律失败。

**内部**（不对外）：AI SDK `streamText` + `@ai-sdk/openai-compatible` 的 `createOpenAICompatible`；错误分类；用量
规整；`cheapModel` 回退；首 token 计时。

**测试**：注入回放 fetch，回放录下的真实服务商 SSE 字节（OpenAI、DeepSeek、Ollama 各一份，去掉个人信息），包括
中途断流、401、429、408、跨域重定向；断言 `CallRecord` 的每个字段。不访问网络。

### 3.6 `packages/core`：固定流程

**它为调用方做什么**：给快照和问题，得到一段带引用的流式 Markdown 和每次调用的记录；调用方不需要知道上下文预算、
检索、长文怎么分组总结、提示词、引用怎么编号与校验。

```ts
// packages/core/src/index.ts
import type { PageDoc, TextAnchor } from "@sidesloth/perception";
import type { CallRecord, Llm, LlmError } from "@sidesloth/llm";

/** 一个可点击的引用。label 是回答里显示的数字，只在这一次回答内有意义。 */
export type Citation = {
  label: number;
  url: string;
  snapshotId: string;
  chunkId: string;
  anchor: TextAnchor;
  excerpt: string; // 块开头约 200 字符，定位不了时在面板里展示
};

export type AnswerEvent =
  | { type: "sources"; sources: readonly Citation[] } // 总是第一个事件：本次可引用的块
  | { type: "progress"; done: number; total: number } // 长文分组总结时的进度
  | { type: "text"; text: string } // Markdown 增量；引用已改写成 [n](cite:n)
  | {
      type: "end"; // 总是最后一个事件
      outcome: "success" | "failed" | "cancelled";
      error: LlmError | null;
      finish: "stop" | "length" | "other" | null;
      calls: readonly CallRecord[]; // 本次所有模型调用，包括失败与取消的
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

- `docs` 是数组（v1 §2 的多 tab 一起问）；M0 的界面只传当前页一个。
- 一次运行内所有检索、预算、生成、引用校验都用传入的同一份快照；`Citation` 带上它的 `snapshotId`。
- `signal` 中止时，所有进行中的分组请求一起中止，最后给出 `outcome: "cancelled"` 的 `end`。
- 页面内容只当数据：放在固定分隔符里，系统提示声明其中的指令一律不执行。M0 没有动作，所以没有"摘要与动作决策
  分两次调用"的问题；M2 起动作决策不经过这两个流程。

**内部**：

- 预算（`budget.ts`，含 `estimateTokens`，不对外）：CJK 字符按 1 个 token，其余按 4 个字符 1 个。**每一次请求**的
  预算都算上系统提示、历史消息、输出预留；长文总结还要算上每组的提示开销和合并阶段的输入（各组摘要之和）。整篇在
  预算内（初值 24k tokens，见 §1.2）就整篇放进第一条 user 消息，顺序固定，追问时前缀不变，利于缓存；超出时用检索。
- 检索：MiniSearch，`addAllAsync` 分批建索引；默认分词器按空白和标点切，中文整句会变成一个词，所以自定义
  `tokenize`：拉丁文按词，CJK 按单字加二元组（单字查询也能命中）。取 top-k 块及其前后邻块。追问省略主语时，把
  上一轮问题与本轮问题合起来检索。
- 长文总结：按章节把块打包成若干组，`cheap` 档逐组总结（并发 2），再用 `main` 档合并；短文一次 `main` 调用。
- 引用编号：在一次运行开始时给所有可引用的块分配**全局唯一**的编号，分组总结时每组用它自己那些块的全局编号，
  合并阶段保留原编号，所以各组之间编号不冲突。流式输出时把 `[n]` 改写成 `[n](cite:n)`，标记被拆在两个增量之间时先
  缓冲；不在 `sources` 里的编号原样留下并计数。

**测试**：用 `createFakeLlm` 记录提示、回放回答。断言：

- 预算：长历史加长文时每次请求都不超预算；首章和尾章都进了某一组。
- 引用：跨组编号唯一；跨增量的 `[1` + `2]` 被正确改写；伪造的 `[99]` 计入 `invalidCitations`。
- 检索：中文单字查询、中文问题检索到中文块、省略主语的追问检索到上一轮的主题。
- 超长文章：走分组路径，进度事件单调递增。
- 取消：中止后没有 `text` 事件，`end.outcome` 是 `cancelled`，进行中的分组请求都收到中止。
- 失败：一组失败时，`end.calls` 里有失败那次的记录（含用量）。

### 3.7 `apps/extension`：入口、平台 adapter 与侧边栏

**入口**（WXT `entrypoints/`）：

| 文件 | WXT 定义 | 内容 |
| --- | --- | --- |
| `entrypoints/background.ts` | `defineBackground` | 安装时 `setPanelBehavior({ openPanelOnActionClick: false })`；`action.onClicked` 里同步调用 `sidePanel.open({ tabId })`，然后 `runtime.sendMessage` 通知面板重查目标页 |
| `entrypoints/sidepanel/index.html`、`main.tsx` | HTML 入口 | 挂载 `App` |
| `entrypoints/reader.ts` | `defineUnlistedScript` | `return readPage(document)` |
| `entrypoints/highlight.ts` | `defineUnlistedScript` | 用一个模块内的标记保证只注册一次消息处理；收到的消息用 zod 校验 |

不起名 `content.ts`：WXT 0.21.5 的 `flat.ts` 会把它识别成 content script，默认要求 `matches`，产物在
`content-scripts/content.js`。也不用 `defineContentScript({ registration: "runtime" })`：WXT 会把它的 `matches`
加进 `host_permissions`，等于安装时要全站权限。

**`reader.js` 的返回值（第 1 步实测）**：Chrome 的 scripting 文档说，脚本最终结果是 Promise 时会等它 resolve。
需要用生产构建核实三件事：经过 WXT 包装后最后一条表达式仍是 `main` 的返回值；拿到 `InjectionResult` 的 `result`
和 `documentId`；页面的 isolated world 里不残留全文（第二次 `executeScript` 检查全局变量）。WXT 0.21 起
`globalName` 默认 `false`，文档说要取返回值需设为 `true`，但 `true` 会把结果存进一个全局变量，和"不残留全文"
冲突。所以先试 `globalName: false`；拿不到返回值时，改为 `reader.js` 用 `runtime.sendMessage` 回传结果（带请求号），
`main` 不返回任何东西。

**平台 adapter**（`src/platform/`，只有这里碰 chrome API）：

```ts
// src/platform/page-access.ts —— seam：生产是 chrome adapter，测试是内存 adapter
export type TargetTab = { tabId: number; url: string | null; title: string | null }; // 有 tabs 时 url 仍可能缺失（极少见）
export type Access = "granted" | "needs-grant" | "denied" | "unsupported"; // unsupported：chrome://、商店页、PDF 查看器等
export type Snapshot = { doc: PageDoc; documentId: string }; // documentId 只在内存里，不落盘

export interface PageAccess {
  current(): TargetTab | null;
  /** 活动页变化、导航、或 SW 转来"图标被点击"时回调。 */
  onTargetChange(cb: (t: TargetTab | null) => void): () => void;
  access(tab: TargetTab): Promise<Access>; // 只查询，不弹窗
  /** 弹授权（按 origin 调 permissions.request）。必须是点击处理里第一个 await。 */
  requestAccess(tab: TargetTab): Promise<Access>;
  /** 注入 reader.js；读取期间标签页导航了就作废。 */
  read(tab: TargetTab, signal: AbortSignal): Promise<
    | { ok: true; snapshot: Snapshot }
    | { ok: false; reason: "empty" | "navigated" | "no-access" | "injection-failed" | "cancelled" }
  >;
  /** 首次调用时注入 highlight.js，之后只发消息；目标是 documentId 对应的文档，文档已不在就返回 "gone"。 */
  highlight(tab: TargetTab, documentId: string | null, anchor: TextAnchor):
    Promise<"shown" | "not-found" | "ambiguous" | "gone">;
  /** 站点授权被撤销（permissions.onRemoved）。 */
  onAccessRevoked(cb: (origin: string) => void): () => void;
}
export function createChromePageAccess(): PageAccess;
```

```ts
// src/platform/chat-store.ts —— 只有 idb 一个实现，测试用 fake-indexeddb
export type Message = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  kind: "question" | "summary" | "answer";
  text: string;
  citations: readonly Citation[];
  status: "streaming" | "done" | "stopped" | "error";
  calls: readonly CallRecord[];
  createdAt: number;
  updatedAt: number;
};
export type Conversation = { id: string; key: string; url: string; title: string; updatedAt: number };

export type ChatStore = {
  /** key 是规范化后的 URL。打开时把仍是 streaming 的消息改为 stopped。 */
  open(url: string, title: string): Promise<{ conversation: Conversation; messages: readonly Message[] }>;
  /** 按 message.id 插入或整条替换，后写为准。 */
  put(message: Message): Promise<void>;
  /** 超过上限（初值 300 个会话，常量）时按 updatedAt 删最旧的会话及其消息。 */
  prune(): Promise<void>;
  /** 清除全部会话（设置页"清除数据"）。 */
  clear(): Promise<void>;
};
export function createChatStore(dbName?: string): ChatStore; // idb，默认库名 sidesloth，版本 1；测试传独立库名
export function conversationKey(url: string): string; // 去掉 hash、utm_* 与常见追踪参数（fbclid、gclid 等）
```

多个窗口各开一个面板、对同一 URL 并发写时：消息按 id 整条替换、后写为准；会话的 `updatedAt` 同样后写为准。
不加锁。已知代价：靠 hash 路由的单页应用（`#/path`）会被并成一个会话。

```ts
// src/platform/settings.ts —— 只有一个 adapter，测试用 WXT 的 fakeBrowser
export type Settings = { version: 1; provider: ProviderConfig | null };
export type SettingsRead = { status: "ok"; settings: Settings } | { status: "unreadable" };
export function loadSettings(): Promise<SettingsRead>; // 读失败或校验失败是 unreadable，不当成"没配置"
/** baseURL 的 origin 变了而 key 没重新填写时，清掉旧 key，要求重新输入。 */
export function saveProvider(p: ProviderConfig): Promise<void>;
export function clearApiKey(): Promise<void>;
export function watchSettings(cb: (s: SettingsRead) => void): () => void;
/** 为服务商的 origin 申请可选主机权限；必须是保存按钮点击处理里第一个调用。 */
export function requestProviderAccess(baseURL: string): Promise<boolean>;
```

`storage.local` 的访问级别：如果 `chrome.storage.local.setAccessLevel` 可用，就在 SW 启动时设为
`TRUSTED_CONTEXTS`，让注入页面的脚本读不到 key（第 1 步核实它是否支持 `local`，还是只支持 `session`）。不支持
时，靠 §3.3 的 import 限制保证注入脚本不碰 `storage`，并在隐私政策里写明。

**侧边栏的深模块 `createChat`**（`src/chat/chat.ts`）：UI 只和它打交道。

```ts
export type DocState =
  | { status: "idle" } | { status: "reading" }
  | { status: "ready"; doc: PageDoc }
  | { status: "no-access"; how: "grant-button" | "click-toolbar" } // 有 URL 时按站点授权，没有 URL 时提示点图标
  | { status: "failed"; reason: "unsupported" | "empty" | "navigated" | "injection-failed" };

export type ChatState = {
  target: TargetTab | null;
  doc: DocState;
  conversation: Conversation | null;
  messages: readonly Message[]; // 默认只含最近 50 条
  hasEarlier: boolean;
  streaming: { messageId: string; text: string; sources: readonly Citation[]; progress: number | null } | null;
  error: { kind: LlmErrorKind | "settings-unreadable" | "no-provider" } | null;
};

export interface Chat {
  readonly state: ChatState; // Solid store，只读
  /** 两者的第一个 await 都是 page.requestAccess（需要时）：前面不能读设置或做别的异步事。 */
  summarize(): Promise<void>;
  ask(question: string): Promise<void>;
  stop(): void;
  loadEarlier(): Promise<void>;
  /** 引用所在快照仍是当前页的快照：按 documentId 高亮；否则按锚点尝试，定位不了就返回 excerpt 让面板展示。 */
  openCitation(c: Citation): Promise<"shown" | { fallback: "not-found" | "ambiguous" | "content-changed" | "other-page"; excerpt: string }>;
}
export function createChat(deps: {
  page: PageAccess;
  store: ChatStore;
  settings: () => SettingsRead;
  llmFor: (p: ProviderConfig) => Llm;
}): Chat; // 必须在 Solid 的 owner 里调用；onCleanup 中止进行中的读取与流
```

它在内部负责：

- **运行号**：每次 `summarize` / `ask` / 读取开一个运行号；所有异步写回（读页结果、流式增量、落盘、错误）先核对
  运行号，旧运行的迟到结果一律丢弃。目标页切换时中止当前运行并切到该页的会话。
- **撤销授权**：`onAccessRevoked` 命中当前页 origin 时，中止该页的读取和所有进行中的模型请求（包括分组总结的
  每一组），状态改为 `no-access`。
- **快照缓存**：按 `snapshotId` 缓存 `PageDoc` 和它的 MiniSearch 索引，只保留最近 3 份（LRU），面板关闭即释放。
- **流式写入**：文字每帧最多写一次 store（AGENTS 里的 `createStreamText` 模式）；落盘节流，最多每秒一次，在 flush
  时合并写，状态是 `streaming`；结束、停止、出错时各写一次终态。不依赖面板关闭时的写入；重开时由 `ChatStore.open`
  把遗留的 `streaming` 改为 `stopped`。

**UI**（`src/ui/`）：`App`、`ChatView`、`MessageList`（`content-visibility: auto` 加 `contain-intrinsic-size`，
最近 50 条，"加载更早"）、`Answer`（`src/ui/markdown.tsx` 懒加载 `stream-markdown-parser`，把节点渲染成 Solid
元素，不用 `innerHTML`）、`Composer`、`SettingsView`（含"测试连接""清除 key"、key 本机明文持久化的说明、便宜模型
为空时的成本说明）、`PageOutline`（第 2 阶段：读页后列出章节，点击即高亮；第 3 阶段的引用复用同一路径）、
`src/ui/i18n.ts`（`msg(key)` 包装 `browser.i18n.getMessage`，key 的类型从 `en/messages.json` 推出）。

Markdown 渲染规则：模型输出里的图片不加载（渲染成文字链接，不发请求）；`cite:` 链接只有在 `sources` 里登记过的
编号才渲染成引用按钮，其他按普通文字显示；普通链接加 `rel="noopener noreferrer"`。

冷启动只加载外壳、输入框和最近消息；`ai`、provider、Markdown 解析器、代码高亮都是动态 import。
`performance.mark("sidesloth:input-ready")` 在输入框可用时打点，bench 读它（§6.3）。这是生产代码里唯一为测量
存在的东西，不发任何请求。

### 3.8 seam 与测试替身一览

| seam / 注入点 | 生产 | 测试 | 依赖类别（DEEPENING.md） |
| --- | --- | --- | --- |
| `Llm` | `createLlm`（AI SDK + openai-compatible） | `createFakeLlm` | 真外部（mock） |
| `fetch`（`createLlm` 的参数） | `guarded-fetch`（origin 核对、授权核对、禁止重定向） | 回放录下 SSE 字节的 fetch；评测用的记录拦截 fetch | 真外部 |
| `PageAccess` | `createChromePageAccess` | 内存 adapter（`src/testing/fake-page-access.ts`）；chrome adapter 本身走 E2E | 真外部 |
| `Document` | 真实页面 | happy-dom 加载保存的真实页面 | 本地可替代 |
| `ChatStore`（不是 seam） | idb | 同一实现跑在 `fake-indexeddb` 上 | 本地可替代 |
| 设置（不是 seam） | `chrome.storage.local` | WXT `fakeBrowser`（`wxt/testing/fake-browser`） | 本地可替代 |

测试按"在接口上测，替换而不是叠加"：每个包的测试只走 §3.4 到 §3.7 列出的接口，不测内部函数（分词器、URL 规范化
这类有独立边界条件的纯函数例外）。

### 3.9 删除测试

| 模块 | 删掉以后 | 结论 |
| --- | --- | --- |
| `perception.readPage` | 范围限定、提取、分块、锚点、哈希散到 reader 入口和侧边栏 | 保留 |
| `llm.createLlm` | AI SDK、错误分类、用量规整散到 core 和设置页 | 保留 |
| `llm.estimateTokens` | 只有 core 用 | 移进 core 的 `budget.ts`，不对外 |
| `llm.checkProvider` | 设置页自己拼最短请求和错误分类 | 保留（错误分类与 `stream` 共用） |
| `core.summarize` / `core.ask` | 预算、检索、分组、引用改写散到 chat | 保留 |
| `chat/stream-text.ts` | 只有 `createChat` 用 | 并进 `chat` 模块的内部文件，不单独导出 |
| `platform/protocol.ts` | 后台与面板两边各写一份消息格式 | 保留，只有 `targetChanged`；高亮改走 `executeScript`（见变更记录 2026-12-17 第 7 步） |
| `ui/virtual-list.ts` | — | 删除，改用 `content-visibility`（§1.2） |
| `ChatStore` 内存版 | — | 删除，用 `fake-indexeddb` |
| `PageAccess` 内存版 | `createChat` 的状态转换只能在 E2E 里测 | 保留 |

### 3.10 manifest 与依赖

M0 提议的 manifest（权限的任何变化都要 owner 同意）：

```jsonc
{
  "manifest_version": 3,
  "default_locale": "en",
  "minimum_chrome_version": "116",
  "permissions": ["sidePanel", "storage", "scripting", "activeTab", "tabs"],
  "optional_host_permissions": ["https://*/*", "http://*/*"],
  "side_panel": { "default_path": "sidepanel.html" },
  "action": {} // 不设 default_popup，否则 action.onClicked 不触发
  // 没有 content_scripts、没有 host_permissions、没有 debugger、没有 web_accessible_resources
}
```

- `scripting`：注入 `reader.js`、`highlight.js`。
- `activeTab`：用户点工具栏图标时拿到当前页的临时访问权与 URL（§3.2）。
- `optional_host_permissions`：按站点授权读页；模型服务商的 origin（`guarded-fetch` 要求它已授权）。
- `tabs`：切换标签页后直接拿到 URL 与标题，用来显示当前页、按 origin 申请授权、按 URL 存会话（owner 于 2026-12-17 选定方案 A）。

白名单以外、M0 需要的依赖（PR 里再附 `pnpm size` 的实测数字）：

| 包 | 用途 | 进入哪个产物与体积 | 替代方案 |
| --- | --- | --- | --- |
| `@ai-sdk/openai-compatible` | v1 §3.8 的默认 provider | 侧边栏懒加载 chunk；体积待第 8 步实测 | 自写 OpenAI 兼容 SSE 客户端（约 150 行），但 v1 已定用 AI SDK |
| `@tailwindcss/vite` | Tailwind v4 的官方 Vite 插件 | 不进产物（构建插件） | Tailwind CLI 单独生成 CSS，多一步构建 |
| `lucide-solid` | 白名单"lucide"在 Solid 下的包，按需引入单个图标 | 侧边栏，每个图标约 1KB 以内（待实测） | 手写内联 SVG |
| `@size-limit/file` | size-limit 量现成文件的官方插件 | 不进产物（开发） | 自写 gzip 体积脚本 |
| `@playwright/test` | 白名单"Playwright"的测试运行器 | 不进产物（开发） | 无 |
| `typescript-eslint`（parser） | eslint-plugin-solid 要解析 TSX | 不进产物（开发） | 无（ESLint 默认 parser 不认 TSX） |
| `happy-dom` | perception 的 DOM 测试与 Node 里的评测 | 不进产物（开发） | linkedom（不实现布局相关 API）；Vitest 浏览器模式（还要 `@vitest/browser-playwright`） |
| `fake-indexeddb` | `ChatStore` 的单测，包括升级迁移 | 不进产物（开发） | 只在 E2E 里测 idb（慢，难覆盖迁移） |
| `@mozilla/readability` 0.6.0（第 6 步选定） | 正文提取，Apache-2.0，无安装脚本 | `reader.js`，整个 `reader.js` 14.23 kB gz | Defuddle（读页脚本 92 kB gz，只留作 bench 开发依赖） |

## 4. 文件清单

M0 结束时新增或修改的文件。路径以仓库根为基准。

```text
package.json                       根：workspace 脚本 check/test/build/test:e2e/size/bench/eval，packageManager
pnpm-workspace.yaml
pnpm-lock.yaml
.node-version                      24
tsconfig.base.json                 strict、project references
biome.json                         格式、lint、禁止 eval/new Function/字符串定时器、包间与注入脚本的 import 限制
eslint.config.js                   只开 eslint-plugin-solid（代码规范"由工具守住的规则"列出的 7 条，error）
.size-limit.json                   每条 gzip: true（size-limit 默认按 brotli 计）
.github/workflows/ci.yml
.github/workflows/release.yml      tag 触发构建商店 zip
scripts/verify-dist.ts             构建后：manifest 权限快照比对；远程代码与网关地址扫描（带已知命中白名单）
THIRD_PARTY_NOTICES.md
docs/privacy.md                    隐私政策（无服务器、不收集数据、key 本机明文持久化）
docs/subsystems/README.md          表格加 M0 的参考
docs/subsystems/model-gateway.md
docs/subsystems/page-reading.md    授权、读页、分块、引用高亮
docs/subsystems/sidepanel-chat.md  会话、流式、存储
docs/subsystems/perf-bench.md      bench、门槛与评测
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
  entrypoints/highlight.ts
  src/platform/page-access.ts
  src/platform/guarded-fetch.ts
  src/platform/chat-store.ts
  src/platform/settings.ts
  src/platform/protocol.ts         highlight.js 的消息协议（@webext-core/messaging）与 zod 校验
  src/chat/chat.ts
  src/chat/stream-text.ts          chat 的内部文件
  src/ui/App.tsx  ChatView.tsx  MessageList.tsx  Answer.tsx  Composer.tsx  SettingsView.tsx  PageOutline.tsx
  src/ui/markdown.tsx
  src/ui/i18n.ts
  src/ui/styles.css
  src/testing/fake-page-access.ts  PageAccess 的内存 adapter
  src/**/*.test.ts                 chat、settings、chat-store、guarded-fetch、conversationKey、i18n 键一致
  e2e/fixtures.ts                  Playwright 加载生产构建；拦截所有请求并记录去向
  e2e/panel.spec.ts  settings.spec.ts  read.spec.ts  highlight.spec.ts
  e2e/summarize.spec.ts  ask.spec.ts  revoke.spec.ts  restore.spec.ts  egress.spec.ts

packages/llm/
  package.json  tsconfig.json
  src/index.ts  src/gateway.ts  src/openai-compatible.ts  src/errors.ts  src/testing.ts
  src/*.test.ts
  test/fixtures/*.sse              录下的真实服务商流，已脱敏；含断流、401、429、408

packages/perception/
  package.json  tsconfig.json
  src/index.ts  src/read.ts  src/scope.ts  src/extract.ts  src/blocks.ts  src/chunk.ts
  src/anchor.ts  src/hash.ts  src/highlight.ts  src/yield.ts  src/schema.ts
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
  lib/metrics.ts                   P95、Event Timing、长任务（对照页差值与 CDP trace）、内存采样
  mock-provider/server.ts          OpenAI 兼容的流式假服务，用于 bench 与 E2E；可起两个实例
  fixtures/pages/*.html            保存的真实页面及其来源与许可证说明
  fixtures/conversation-500.json  conversation-1000.json
  fixtures/long-answer.md
  perf/cold-start.bench.ts  input-latency.bench.ts  long-tasks.bench.ts
  perf/inject-read.bench.ts  list-replay.bench.ts  self-test.bench.ts
  report/memory.ts                 内存与残留，只出报告
  extract-compare/run.ts           Defuddle 与 Readability 的对比
  eval/web-qa/cases/*.json
  eval/run.ts                      Node 里跑 perception + core + 真实模型或回放
  eval/reports/                    评测报告（提交进仓库）
```

## 5. 分步实施

分四个阶段，每个阶段一个 PR；每个提交带上它自己的测试和文档（标题按[提交](../code-standards.md#提交)的格式，
正文写验证记录）。依赖构建产物的检查放在构建能跑通之后。第 1 个提交的 PR 同时把本计划改为 `in-progress`。

### 阶段 1：最小可加载扩展与真实授权实测

| # | 提交标题（草拟） | 内容 | 本步的验证 |
| --- | --- | --- | --- |
| 1 | `build: pnpm workspace with WXT and a Solid 1.x side panel opened from the toolbar icon` | 根配置；`background.ts` 的打开方式（§3.2）；侧边栏只有外壳和输入框；`_locales`；`pnpm check / test / build` 可跑 | `pnpm check`、`pnpm build`；手动加载 |
| 2 | `sidepanel: show the active page and whether sidesloth may read it` | `page-access` 的 `current` / `access` / `requestAccess` / `onTargetChange`；无权限状态与重新授权入口；`reader.ts`、`highlight.ts` 的最小版本（只返回标题，只回 `ping`）。**完成 §3.2 与 §3.7 的全部实测**：授权路径、`getContexts`、产物路径、manifest 无全站注入、`result` 与 `documentId`、不残留、重复注入不叠加监听器、`storage.local.setAccessLevel` | 实测在全新配置下真实点击完成，Chrome 与 Edge 各一次；结果写进提交正文和本计划的变更记录（owner 据此于 2026-12-17 选定方案 A） |
| 3 | `build: production build checks manifest permissions and scans for remote code` | `scripts/verify-dist.ts` 接在 `pnpm build` 后。先实测 `eval(`、`new Function(` 与网关地址的字符串扫描在依赖上有没有误报，把已知命中写进白名单（文件、命中串、来源依赖） | 故意加一个权限、在自己的代码里加一行 `eval`，构建都失败；白名单外的新命中也失败 |
| 4 | `ci: size limits and extension E2E load the production build` | `.size-limit.json`（首屏 JS、`highlight.js`、`reader.js` 分开列）；`e2e/fixtures.ts`（Playwright Chromium，拦截并记录所有请求）；`panel.spec.ts`；CI 工作流 | 故意把一个大依赖打进 `highlight.js`，`pnpm size` 失败 |

### 阶段 2：读页与定位

| # | 提交标题（草拟） | 内容 | 本步的验证 |
| --- | --- | --- | --- |
| 5 | `perception: read a bounded page snapshot with headings, anchors and an identity` | `readPage` 全部（范围限定、降级、Defuddle 同步路径、分块、锚点、`snapshotId`）；`reader.ts`；`PageAccess.read` | happy-dom 夹具测试（§3.4）；`read.spec.ts`：读夹具页、对外请求为零、导航中作废；量注入加解析加分块的耗时与长任务 |
| 6 | `perception: compare Defuddle and Readability on the five fixtures` | `bench/extract-compare`；按结果选定提取器；结论写进本计划的变更记录 | 报告含 5 个夹具的要点覆盖、gz 体积、解析耗时 |
| 7 | `sidepanel, perception: clicking a section highlights it on the page` | `highlight`、`highlight.ts`、`protocol.ts`、`PageAccess.highlight`、`PageOutline` | `highlight.spec.ts`：出现高亮、多处匹配与找不到时的结果、页面重载后 `gone`、重复注入不叠加监听器；`highlight.js` < 30KB gz |

### 阶段 3：模型配置与流式回答

| # | 提交标题（草拟） | 内容 | 本步的验证 |
| --- | --- | --- | --- |
| 8 | `llm: openai-compatible gateway with typed outcomes, usage and redacted errors` | `packages/llm` 全部；录制 SSE 夹具 | 单测（§3.5）：断流、401、429、408、用量缺失、测试 key 搜不到 |
| 9 | `sidepanel: settings save the provider, grant its origin and clear the key` | `settings.ts`、`guarded-fetch.ts`、`SettingsView`、i18n | fakeBrowser 单测（读失败为 unreadable、不覆盖已存值、换 origin 清 key）；`settings.spec.ts`：对 mock-provider 测试连接、拒绝授权时请求不发出 |
| 10 | `core: summarize by sections with citations unique across groups` | `summarize`、`budget.ts`、引用编号与改写 | fake Llm 单测（§3.6） |
| 11 | `core: answer follow-ups over the snapshot with BM25 and citations` | `ask`、检索、中文分词、追问 | 同上 |
| 12 | `sidepanel: chat streams cited answers, stops, and cancels on revoke` | `createChat`（运行号、快照缓存、撤销）、`ChatView`、`Answer`、`Composer` | 单测：A→B→A、停止与切页后的迟到增量、两组并发时撤销；`summarize.spec.ts`、`ask.spec.ts`、`revoke.spec.ts`；`egress.spec.ts`（§6.2） |

### 阶段 4：会话恢复与性能验收

| # | 提交标题（草拟） | 内容 | 本步的验证 |
| --- | --- | --- | --- |
| 13 | `sidepanel: chats are saved while streaming and restored per page` | `chat-store.ts`（`conversationKey`、LRU、`streaming` 恢复为 `stopped`）、`MessageList`、"加载更早" | fake-indexeddb 单测；`restore.spec.ts`：同一 URL 重载后旧引用展示摘录、关闭面板后迟到的响应不写入 |
| 14 | `bench: cold start, input latency, long task, read and list replay gates` | `bench/perf` 全部、`gates.ts`、自检用的故障构建（§6.3）；CI 跑并卡门槛 | 故障构建下 bench 报失败；生产构建连跑 3 次记录离散度 |
| 15 | `bench: memory and leftover report` | `bench/report/memory.ts` | 串行多轮采样的报告写进本计划变更记录；不卡 CI |
| 16 | `bench: web page QA eval in Node with five cases and the first report` | `bench/eval`；`pnpm eval` | 跑一轮真实模型、一轮本地回放，报告分开列 |
| 17 | `docs, ci: subsystem references, privacy policy, notices and the store zip` | §4 列出的文档；`release.yml`；AGENTS"当前阶段" | 链接检查；本地 `wxt zip` 的产物能在干净配置里安装 |

**单列的验收项：商店未公开安装。** 由 owner 用第 17 步的 zip 提交 Chrome Web Store 与 Edge Add-ons（需要 v1 §10
的开发者账号）；有账号之后才能实测，实测前 M0 不算完成。

## 6. 验证

### 6.1 测试分层

| 层 | 工具 | 覆盖 | 什么时候跑 |
| --- | --- | --- | --- |
| 包的单测 | Vitest（Node；perception 用 happy-dom） | §3.4 到 §3.6 的接口不变量 | `pnpm test`，每个 PR |
| 侧边栏逻辑 | Vitest + fakeBrowser + fake-indexeddb + 内存 `PageAccess` | `createChat` 的状态转换、迟到消息、落盘状态；设置读写；`guarded-fetch` | `pnpm test` |
| 扩展 E2E | Playwright，加载 `pnpm build` 的产物 | 设置、读页、高亮、总结、追问、停止、撤销、恢复、外发 | `pnpm test:e2e`，每个 PR |
| 授权路径 | 人工，全新浏览器配置，真实点击 | §3.2 的实测清单 | 第 2 步；之后改到打开方式或权限时重做 |
| 性能 | Playwright + CDP，bench 专用 | §6.3 | `pnpm bench`，每个 PR |
| 评测 | Node + 真实模型或回放 | §6.5 | `pnpm eval`，手动，不进 CI |

所有自动测试不访问网络：模型用 `mock-provider` 或回放的 SSE；页面由本地服务器提供。

Playwright 加载扩展：用 Playwright 自带的 Chromium（`channel: "chromium"`）以 `launchPersistentContext` 加
`--disable-extensions-except` 与 `--load-extension`，临时 user data dir；扩展 ID 从 service worker 的 URL 取。
Chrome 正式版 137 起不再接受 `--load-extension`，所以自动化只在 Playwright Chromium 上跑，Edge 用手动冒烟。
（这段按记忆的 Playwright 官方"Chrome extensions"文档写，第 4 步核实。）E2E 用普通标签页打开 `sidepanel.html`，
所以测不到真实的授权路径；为了让被测页保持活动，E2E 把面板页开在另一个窗口里，并在用例里说明这个局限。

### 6.2 外发请求与构建后检查

真正的保证是**网络层断言**：E2E 与评测拦截所有请求，断言只发往用户配置的服务商和本地夹具服务器。

- E2E（`egress.spec.ts` 等）：Playwright 路由记录侧边栏、SW 与被测页上下文的全部请求。用例覆盖：测试 key 在请求
  以外的任何地方（日志、控制台、IndexedDB、错误界面）都搜不到；两个 mock-provider 实例，切换 baseURL 后请求只去
  新的一个、旧 key 已被清掉；拒绝授权时请求不发出；服务商返回跨域 302 时请求失败且不跟随；中途断流时消息以
  `error` 落盘、界面可重试。每个用例检查请求去向、控制台日志内容和最终状态三样。
- 评测：注入 `createLlm` 的 fetch 和全局 `fetch` 都换成记录器，意外目的地直接让评测失败。
- 构建后检查（`pnpm build` 的一部分，辅助）：`manifest.json` 的四类权限与 `apps/extension/manifest.permissions.json`
  完全一致；不出现 `debugger` 权限、`content_scripts`、`host_permissions`；产物里的 `eval(`、`new Function(`、字符串
  定时器、指向远程的脚本地址、Vercel AI 网关地址，除白名单里登记过的已知命中外一律失败。`ai` 静态导入了
  `@ai-sdk/gateway`，网关地址可能本来就在包里，所以这项扫描只能发现新增的命中，证明不了"不外发"。

### 6.3 性能预算与测量

门槛来自[代码规范](../code-standards.md#性能门槛)，`bench/gates.ts` 照抄，只能收紧。每项都在生产构建上跑，
P95 取 30 次。预算分开列，拆包不等于豁免：

| 预算 | 门槛 | 怎么测 | M0 是否卡 CI |
| --- | --- | --- | --- |
| 侧边栏首屏 JS | < 200KB gz | size-limit：`sidepanel.html` 引用的首屏 chunk 合计；懒加载 chunk 单独列出 | 卡 |
| 常驻脚本 | < 30KB gz，注入 < 50ms | M0 没有常驻脚本；门槛留给 M2 | — |
| `highlight.js` | < 30KB gz，注入 < 50ms | size-limit；侧边栏调 `executeScript` 到返回的时间 | 卡 |
| `reader.js` | ≤ 16 kB gz（实测 14.23 kB 加 10% 向上取整） | size-limit | 卡 |
| 单次读页合计（注入 + 解析 + 分块） | 1 万字中文夹具 P95 ≤ 150ms（第 6 步实测 8.6ms） | 扩展页调 `executeScript` 到拿到结果的时间，在 1 万字中文页和超大页夹具上 | 第 14 步起卡 |
| 侧边栏冷启动到可输入 | P95 ≤ 300ms | 新标签页打开 `chrome-extension://<id>/sidepanel.html`，读 `sidesloth:input-ready` 相对导航开始的时间；与第 2 步真实点击打开时的手动测量对照，写明偏差 | 卡 |
| 输入到绘制 | P95 ≤ 50ms | 在输入框打 50 个字符；Event Timing 的 `PerformanceObserver` 显式设 `durationThreshold: 16`（默认 104ms 会漏掉 50 到 104ms 的超标输入）；分空闲、长 Markdown 流进行中、500 条和 1000 条消息三种 | 卡 |
| 扩展引起的 >50ms 长任务 | 0 | 侧边栏：长任务全部算扩展的。页面：LoAF 对 isolated world 脚本的归因不完整，所以用对照页差值（同一夹具、同一操作，加载与不加载扩展各跑一遍，比较长任务的个数与时长），并用 CDP trace 在超标时定位到扩展脚本 | 侧边栏卡；页面在读页之外的场景卡；读页本身产生的长任务 M0 只报数 |
| 内存 | 不设门槛 | 见下 | 只出报告 |

**自检**：bench 先证明自己会报错。用一个只给 bench 用的故障构建（编译期开关打开，生产构建里由
`verify-dist` 确认这段代码不存在）人为加入 80ms 的读页卡顿和 70ms 的输入延迟，`self-test.bench.ts` 断言对应项
失败。

**内存与残留**：M0 只测量、出报告。在固定环境里串行多轮采样：Linux 上读 Chromium 各进程的
`/proc/<pid>/smaps_rollup` 求 PSS，对照不加载扩展的同一场景，分别记录扩展进程和页面进程的峰值增量；开关
`sidepanel.html` 20 次后，页面目标的 DOM 节点数与监听器数（CDP `Performance.getMetrics`）、高亮注册表、扩展进程
PSS 与基线的差。容差在有数据之后再提，提议时写明是哪几轮的实测值；本文不写任何建议值。

**回放场景**：500 条与 1000 条消息（打开侧边栏前写进 IndexedDB）、长 Markdown 流（`mock-provider` 以约
200 token/s 流出 `long-answer.md`）。

**固定设备**：GitHub 托管的 Linux runner，固定 Playwright Chromium 版本、夹具与输入；第 14 步记录 3 次连跑的
离散度，抖动大到门槛误报时换自托管 runner。

### 6.4 引用、取消与持久化的验证

| 场景 | 期望 |
| --- | --- |
| 同一 URL 重载、内容变了 | 新快照的 `snapshotId` 不同；旧会话里的引用按锚点尝试，定位不了时展示摘录并说明"页面内容已变化" |
| 锚点在新页面上匹配到多处 | 展示摘录并说明无法唯一定位 |
| 标签页 A → B → A | 回到 A 时用缓存的快照（若仍在最近 3 份里）；B 上的迟到增量不出现在 A 的会话里 |
| 分组总结两组并发时撤销站点授权 | 两组请求都中止；消息以 `stopped` 落盘；状态变为 `no-access` |
| 面板关闭后迟到的响应 | 不写入任何会话；重开时上次的 `streaming` 消息显示为 `stopped`，已流出的文字还在 |
| 开关面板 20 次 | 页面里没有残留的监听器与高亮；进入内存报告 |

### 6.5 评测（第 1 类任务）

- 5 个用例：保存的真实页面 + 任务（总结或问题）+ 必须覆盖的要点 + 是否必须引用。页面包括一篇长中文文章、一篇
  英文技术文档、一个有表格的页面、一个短新闻页、一个超长的多章节页面。问题覆盖中文单字查询、省略主语的追问、
  只在首章或尾章里的答案；另有一个诱导模型编造引用的问题。
- `pnpm eval` 在 Node 里直接跑：happy-dom 加载夹具页 → `perception.readPage` → `core.summarize` / `core.ask` →
  `createLlm`（真实模型，环境变量里的 baseURL、key、模型）。不经过界面，也不读 IndexedDB；界面路径由 E2E 覆盖。
  已知差异：happy-dom 不算样式，按样式隐藏的元素可能被读进来，所以评测量的是固定流程，不是扩展里的提取效果。
- 两类结果分开报告：**真实模型**（质量与 token）和**本地回放**（用录下的模型回答回放，只检查流程与引用改写的
  回归，不计质量）。
- 自动检查：引用的块都存在、引用的块包含要点原文、无效引用数；要点覆盖用关键词列表判定。人工结论一栏由检视者填。
- 每次调用记录实际模型、结束原因、无效引用数、首 token 时间、用量（失败的请求也记）。主指标 = 所有尝试的总 token
  / 成功数；同时报成功率、首 token 时间、总延迟。
- 基线（Codex 浏览器工具、agent-browser、Playwright MCP 扩展模式）由独立检视者在相同条件下复核，按同一 JSON 格式
  导入报告。
- key 只从环境变量读，不写进报告和日志；报告提交前搜索 key 的前缀确认不在。

## 7. 为 M1 到 M3 预留，但 M0 不实现

| 预留 | 怎么留 | 给谁 |
| --- | --- | --- |
| 引用自带来源与锚点 | `Citation` 有 `url`、`snapshotId`、`anchor`、`excerpt`，不依赖 DOM | M3 证据系统：一条证据 = 来源 + 锚点 + 文本 |
| 视频时间段引用 | M1 给 `Chunk` 加可选的 `time: { start; end }`，新建 `packages/adapters` 产出同样的 `PageDoc` | M1 |
| `highlight.js` 的消息协议 | 集中在 `protocol.ts`，按消息名扩展；M2 的常驻感知 / 动作脚本另起入口 | M2 |
| `ProviderConfig.kind` 是联合 | 新 provider 是 `llm` 内部的一个懒加载分支 | M1 起 |
| `ChatStore` 的 schema 带版本 | idb 版本号 + 迁移函数，M0 是 1 | 所有以后的存储变化 |

不预留：Agent Runtime 的接口、动作工具的 schema、批处理引擎、技能格式。它们的形状取决于 M2、M3 的实测，现在定
只会被推翻。（`core.ask` 接受多个文档不算预留，见 §1.1。）

## 8. 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 提取器的解析是同步的，并且要克隆文档 | 大页面上读页是一个长任务 | 解析前限定范围与降级（§3.4）；第 6 步选了更小更快的 Readability；读页长任务 M0 只报数 |
| `executeScript` 取返回值依赖 `globalName: true`，而它会把结果留在全局 | 页面里残留全文 | 第 2 步实测；不行就改为 `runtime.sendMessage` 回传 |
| `storage.local.setAccessLevel` 可能只支持 `session` | 注入脚本理论上读得到 key | 第 2 步核实；不支持时靠 import 限制并写进隐私政策 |
| `ai@7` 静态依赖 `@ai-sdk/gateway` | 字符串扫描证明不了不外发 | 只传 provider 实例；网络层断言（§6.2） |
| `permissions.request` 要用户手势，前面有 `await` 会丢手势 | 授权弹窗不出现 | `Chat` 与 `settings` 的接口约定它是第一个 await；E2E 覆盖"首次在新站点总结"；真实点击实测 |
| Playwright 打不开真正的侧边栏；CI runner 性能抖动 | bench 数字偏离真实、门槛误报 | 与真实点击的手动测量对照；记录离散度；抖动大就换自托管 runner |
| 故障构建与生产构建不是同一份产物 | 自检证明的是 bench 的判定逻辑，不是生产构建本身 | 门槛数值只用生产构建测；故障代码由 `verify-dist` 确认不在生产构建里 |
| npm 上 `solid-js` 的 latest 是 2.0.5 | 直接安装会装到 Solid 2 | 锁 `solid-js@^1.9`；`@wxt-dev/module-solid@1.1.4` 用的 `vite-plugin-solid@2.11` 要求 `solid-js ^1.7.2` |
| npm 上 TypeScript 的 latest 是 7.0.2，`typescript-eslint@8.76` 要求 `<6.1.0` | lint 跑不起来 | 锁 `typescript@~6.0` |
| `stream-markdown-parser` 体积未实测（依赖 markdown-it-ts 及 6 个插件） | 侧边栏懒加载 chunk 偏大 | 懒加载；第 12 步量；超出合理范围时向 owner 提议换方案 |
| `content-visibility` 下 1000 条消息的 DOM 仍全部存在 | 内存与输入延迟可能超标 | 默认只渲染 50 条；bench 回放 1000 条，超标再上虚拟列表 |
| 评测在 happy-dom 里跑，与扩展里的提取不完全一致 | 评测高估或低估提取质量 | 报告写明；提取质量由第 6 步的对比在真实浏览器里量 |
| 没开 CORS 的服务商、本地 Ollama 的 Origin 检查 | 测试连接失败 | 保存时申请服务商 origin 的主机权限；Ollama 的 `OLLAMA_ORIGINS` 写进设置页提示（待实测） |
| 夹具页面的许可证 | 不能转载的内容不能进仓库 | 用 CC BY-SA 的维基百科、MDN 等并附来源与许可证；中文长文自己写 |

## 参考

依赖的版本与 API 于 2026-12-16 核对。Context7 在核对过程中断开，未能查到的部分直接读 npm 上当前版本的包内容
（`package.json`、类型声明、README）；两者都没覆盖的标"待核实"。

| 依赖 | 版本 | 核对了什么 | 来源 |
| --- | --- | --- | --- |
| `wxt` | 0.21.5 | 侧边栏 HTML 入口；`defineUnlistedScript` 的 `globalName` 默认 `false`；`registration: "runtime"` 把 matches 加进 `host_permissions`；`content.ts` 被 `flat.ts` 识别为 content script（gpt 检视核对）；`wxt/testing/fake-browser`、`wxt/testing/vitest-plugin`；Node ≥ 22 | Context7 `/websites/wxt_dev`；包内 `types.d.mts`、`package.json` |
| `@wxt-dev/module-solid` | 1.1.4 | `modules: ["@wxt-dev/module-solid"]`；依赖 `vite-plugin-solid ^2.11.6`（要求 `solid-js ^1.7.2`） | 包内 README、npm |
| `solid-js` | 锁 1.9.x（latest 为 2.0.5） | 见风险 | npm |
| `ai` | 7.1.5 | `streamText`（`fullStream`、`onError`、`maxRetries`）、`ToolLoopAgent` 在导出里；测试替身 `MockLanguageModelV4`（`ai/test`）与 `simulateReadableStream`；依赖 `@ai-sdk/gateway`；peer `zod ^3.25.76 \|\| ^4.1.8`；默认 `onError` 的控制台输出与重试的状态码范围待第 8 步核实 | Context7 `/websites/ai-sdk_dev`；包内类型声明 |
| `@ai-sdk/openai-compatible` | 3.0.105 | `createOpenAICompatible({ name, baseURL, apiKey })`；流式用量选项名待第 8 步核实 | Context7；包内类型声明 |
| `defuddle` | 0.19.13 | 浏览器用 `new Defuddle(document).parse()`；核心包只出 HTML，Markdown 要 `defuddle/full`；`useAsync` 选项；`parseAsync` 与异步 extractor 会请求第三方；`parse()` 先克隆文档；核心包约 94KB gz、full 约 214KB gz（本地 gzip -9 实测） | Context7 `/kepano/defuddle`；包内产物 |
| `@mozilla/readability` | 待第 6 步 | 体积、API、许可证（Apache-2.0）待核实 | 待核实 |
| `minisearch` | 7.2.0 | `fields`、`storeFields`、`tokenize`、`processTerm`、`addAllAsync`、`toJSON` / `loadJSON`；未压缩的 ES 产物 gzip 后约 18KB | Context7 `/lucaong/minisearch`；包内产物 |
| `size-limit`、`@size-limit/file` | 14.3.0 | 有 `file` 插件时默认按 brotli 计，`gzip: true` 才按 gzip | 包内 `create-reporter.js`、`get-config.js` |
| `@webext-core/messaging` | 4.0.2 | `defineExtensionMessaging<ProtocolMap>()`；`sendMessage(type, data, tabId)` | 包内 README 与类型声明 |
| `stream-markdown-parser` | 1.2.36 | 输出结构化节点；依赖 markdown-it-ts 与 6 个插件；打包体积待核实 | npm |
| `@playwright/test` | 1.66.0 | 加载扩展的参数与做法待核实（§6.1） | 待核实 |
| `vitest` | 5.1.2 | — | npm |
| `typescript` | 锁 6.0.x | typescript-eslint 8.76 的 peer 要求 `<6.1.0` | npm |
| Chrome API | — | `sidePanel.open`、`setPanelBehavior`（116+）；`executeScript` 等待 Promise 结果、返回 `documentId`；`runtime.getContexts`；`storage.local.setAccessLevel`；CSS Custom Highlight（105+）；`scheduler.yield`（129+，缺失时退回 `setTimeout`）；Event Timing 的 `durationThreshold`：第 2 步对照 Chrome 文档与实测核实 | [scripting 文档](https://developer.chrome.com/docs/extensions/reference/api/scripting)；其余待核实 |
| Chromium 源码 | main | 点击用于切换侧边栏时跳过 activeTab 授权 | [extension_action_runner.cc L110-L155](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/extension_action_runner.cc#L110-L155)（gpt 检视核对） |

方法：Matt Pocock 的 codebase-design 技能（SKILL.md、DEEPENING.md、DESIGN-IT-TWICE.md）。

## 未决问题

owner 已确认浏览器下限、大部分依赖和授权方案（见 §1.2）。读页实验相关的未决问题 1、3 已按 owner 授权的决策规则
于 2026-12-17 关闭（见变更记录）。目前没有未决问题。

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-22 | §1 网页总结改为先说结论、再按重要性列要点，与 [v1 设计](2026-12-16-v1-design.md) §2 一致 | owner |
| 2026-12-21 | [标签页引用计划](2026-12-21-tab-references.md)以安装时声明 HTTP(S) 全站权限取代方案 A 的按站申请；保留 `activeTab` 和单站授权兜底 | owner |
| 2026-12-21 | §3.2 上下文表对照 M0 与[后台执行计划](2026-12-21-background-agent-runtime.md)：回答执行和会话写入转到后台，面板发起高亮连接 | owner |
| 2026-12-20 | 真实模型评测完成（[M0 评测计划](2026-12-20-m0-eval-and-fixes.md) §3）：先修了评测脚本把模型请求交给拒绝一切的桩的错误；DashScope 的 `deepseek-v4.1-flash-1214`，8 轮通过 7 轮，每次成功约 7301 token，意外请求 0，[报告](../../bench/eval/reports/2026-12-20-real.md)与录制的回答进仓库。长中文页总结失败：思考内容耗掉 1500 token 的回答预算，结束原因 `length`。商店未公开安装与手动清单仍未完成，状态保持 `in-progress` | owner（评测计划 §1） |
| 2026-12-17 | 阶段 4 第 17 步（claude 决定，owner 已授权）。补 `THIRD_PARTY_NOTICES.md`（由 `scripts/third-party-notices.mjs` 从扩展的生产依赖树生成，CI 用 `--check` 守住）、`release.yml`（版本 tag 触发，核对 tag 与版本号后跑全部检查与 bench，生成 `sidesloth-<版本>-chrome.zip` 并挂到草稿 release）、`pnpm zip`（`wxt zip` 后对同一目录再跑一次 `verify-dist`）；隐私说明已在第 13 步按 M0 重写。本地 zip 解压后在干净配置里能加载、面板可输入。M0 的 17 个提交都已完成，但完成标准里"可在商店以未公开方式安装"按规则 7 不在本次范围，"真实模型评测"按规则 6 待 key，所以计划状态保持 `in-progress`；AGENTS 的"当前阶段"改为 M0 收尾 | claude（owner 授权） |
| 2026-12-17 | 阶段 4 第 16 步（claude 按规则 6 决定）。环境变量里没有可用的模型配置（只有 Claude Code 自己的 `ANTHROPIC_BASE_URL`，不是 sidesloth 的服务商配置，也不是 openai-compatible），所以只跑回放，真实模型评测标为"待提供 key 后运行"。没有录制的回答可回放，回放用脚本模型：按要点在送进模型的段落里找关键词并引用其编号，因此回放能抓到读页、检索、提示与引用改写的回归（实测：让提取丢掉表格后 en-table 失败），但不说明回答质量。`pnpm eval` 经 Vite 的 `runnerImport` 加载，因为 Node 自带的 TypeScript 支持解析不了包里的无扩展名导入。回放报告 `bench/eval/reports/2026-12-17-replay.md`：8 轮全部通过、意外请求 0、token 不适用。基线（Codex 浏览器工具、agent-browser、Playwright MCP 扩展模式）未做，留给独立检视者 | claude（owner 授权） |
| 2026-12-17 | 阶段 4 第 15 步，内存与残留报告（规则 5：只测量、不卡 CI）。`node bench/report/memory.ts --rounds 3`，Windows 11 开发机，Playwright Chromium 160.0.8195.19，夹具 `zh-long-article`，所有 Chromium 进程的私有内存之和（Linux 上用 PSS）。三轮：不带扩展 271.1 / 271.6 / 269.7 MB；空闲增量 22.9 / 20.2 / 32.4 MB；读页加高亮、面板以标签页和真实侧栏各开一个时的峰值增量 157.7 / 148.9 / 165.4 MB；开关面板 20 次后比空闲高 133.2 / 128.4 / 136.0 MB，但扩展渲染进程强制 GC 后 JS 堆从 2.0 MB 回到 1.4 MB、文档数回到 2，页面 DOM 节点 557 与事件监听 0 前后不变，`CSS.highlights` 关闭面板后为 0，所以进程级差值是渲染进程复用与分配器保留，不是泄漏（另做 40 次开关的探测，GC 后 JS 堆始终 1.4 MB）。容差提议（claude，待 CI 的 Linux 数据确认后再定是否卡 CI）：空闲增量 ≤ 40 MB（三轮最大 32.4 加约 20%）；读页峰值增量 ≤ 200 MB（最大 165.4 加约 20%，含一个额外的面板标签页）；开关面板 20 次后扩展进程 GC 后 JS 堆增量 ≤ 1 MB、文档数不增、页面 DOM 节点与事件监听不增、高亮为 0；进程级残留只报数 | claude（owner 授权） |
| 2026-12-17 | 阶段 4 第 14 步（claude 决定，owner 已授权）。`pnpm bench` 是 Node 脚本（不走 Playwright 测试运行器），量冷启动、四种输入场景、侧边栏长任务、读页、高亮与外发。与 §6.3 的差异：故障构建的读页卡顿从 80ms 改为 160ms，因为读页长任务按规则 4 只报数，要靠读页 P95 ≤ 150ms 这一门槛抓它；"长 Markdown 流进行中"的输入延迟量不到（服务商授权无法自动化），改量一条已渲染的约 9000 字符长回答。Windows 开发机上连跑 3 次：冷启动 P95 29.7 / 30.0 / 32.9ms，输入到绘制 P95 均 32ms（500、1000 条与长回答同），侧边栏长任务 0，高亮注入 P95 4.1 / 3.7 / 6.4ms，读 1 万字中文页 P95 6.3 / 6.8 / 8.6ms，外发 0。自检：输入 88ms、长任务 200 个、读页 166.5ms，三项都失败。CI 加 `pnpm bench`（GitHub Linux runner，尚未运行） | claude（owner 授权） |
| 2026-12-17 | 阶段 4 第 13 步（claude 决定，owner 已授权）。`ChatStore.open` 返回该页全部消息，"最近 50 条"由消息列表按窗口显示（`ChatState` 不另设 `hasEarlier`）。`conversationKey` 还会给查询参数排序。读取 IndexedDB 时校验失败的记录跳过。打开会话与提问并发时，读出的历史与新消息合并，提问等历史读完再写消息。设置页加"删除所有已保存的对话"。依赖 `idb` 8.0.4（白名单）、`fake-indexeddb` 6.2.9（§3.10 已同意，开发依赖） | claude（owner 授权） |
| 2026-12-17 | 阶段 3 第 12 步（claude 决定，owner 已授权）。按 §8 风险表"超出合理范围时提议换方案"：`stream-markdown-parser` 打出来的懒加载块 149.85 kB gz，首次求值会在侧边栏里形成长任务，弃用；改为自写约 200 行的解析器（标题、段落、嵌套列表、引用、代码块、表格、行内代码、粗斜体、链接），渲染块 2.48 kB gz，同步更新代码规范依赖表。`createChat` 的依赖多一个 `flows`（动态 import `@sidesloth/core`）与可注入的帧调度；消息在本步按 URL 存在内存里，第 13 步接 `ChatStore`。Playwright 不能应答权限弹窗，所以 `summarize.spec`、`ask.spec`、`revoke.spec`、`egress.spec` 中需要服务商已授权的部分改由 `createChat` 的单测（内存 `PageAccess` 加假模型）覆盖；E2E 合并为 `chat.spec`，覆盖无服务商和未授权两条路径的零外发与 key 不泄露。章节点击与引用共用 `openCitation`，高亮结果 `gone` 对外报为 `content-changed` | claude（owner 授权） |
| 2026-12-17 | 阶段 3 第 9 步（claude 决定，owner 已授权）。保存设置时 `permissions.request` 仍是点击里的第一个调用，但不 await 它再保存，而是与保存并行，未应答的弹窗不会挡住保存。Playwright 无法应答浏览器权限弹窗（`developerPrivate.addHostPermission`、预写配置文件、`--apps-gallery-install-auto-confirm-for-tests` 都实测无效），所以 §6.2 中需要"服务商已授权"的 E2E（对 mock-provider 测试连接成功、两个实例切换、跨域 302、断流落盘）改由单测覆盖：guarded-fetch 用 fakeBrowser 的授权、网关用回放 fetch；E2E 只覆盖未授权时不发请求、保存与换 origin 清 key、key 不回到页面。zod 的对象模式会探测 `new Function`，每个用到 zod 的入口先导入 `zod-jitless` 关掉；`verify-dist` 登记它和 `ai` 带进来的网关地址与文档链接三项已知命中，构建路径统一用 `/`。首屏 JS 因设置所需的 zod 校验增至 29.14 kB gz（门槛 200 kB） | claude（owner 授权） |
| 2026-12-17 | 阶段 3 第 8 步（claude 决定，owner 已授权）。环境变量里没有可用的模型配置，也无法访问服务商，SSE 夹具按 OpenAI、DeepSeek、Ollama 的文档格式手写（`packages/llm/test/fixtures/README.md`），不是录制的；拿到 key 后替换，测试不变。错误分类与 §3.5 的两处差异：没有状态的 `TypeError` 归为 `network` 而不是 `no-permission`，因为 `guarded-fetch` 在发出前已核对主机权限，之后的 `TypeError` 是断网或断流；`no-permission` 只来自注入 fetch 抛出的 `FetchBlockedError`。200 之后断流被 AI SDK 包成带 200 状态的 API 错误，也归为 `network`。缓存命中改从服务商原始用量读（AI SDK 在服务商未报告时填 0，与"拿不到就是 null"冲突），并顺带规整 DeepSeek 的 `prompt_cache_hit_tokens`。流式用量选项名核实为 `createOpenAICompatible` 的 `includeUsage`（`ai` 7.1.5、`@ai-sdk/openai-compatible` 3.0.105 的类型声明）。AI SDK 错误类按 `name` 匹配，不静态导入，避免 SDK 进首屏 | claude（owner 授权） |
| 2026-12-17 | 阶段 2 第 7 步（claude 决定，owner 已授权）。高亮不走 `@webext-core/messaging`：它的 `sendMessage` 只能指定 `tabId` 和 `frameId`，不能指定 `documentId`，页面重载后消息会落到新文档上。改为 `executeScript` 以 `documentIds` 定向，先注入 `highlight.js`（幂等地放一个处理对象），再用 `func` 调它；文档已不在时返回 `gone`。阶段 1 的 `ping` 消息随之删除，`protocol.ts` 只剩 `targetChanged`，`highlight.js` 不挂任何消息监听。显示高亮时 `highlight.js` 向扩展开一个端口，面板（`onTargetChange` 订阅期内）接住它，面板关闭端口断开，页面清除高亮，满足 §6.4"开关面板后页面无残留高亮"。`PageOutline` 按以标题开头的块列出章节，点击即高亮整块；找不到、多处匹配、文档已变分别提示。同 URL 重载后快照保留，点击得到 `gone` 并提示重新读取 | claude（owner 授权） |
| 2026-12-17 | 阶段 2 第 6 步（claude 按 owner 授权的决策规则 1 到 4 决定）。`node bench/extract-compare/run.ts --runs 30 --extension`，Playwright Chromium 160.0.8195.19，Windows 11 开发机，每项 3 次预热加 30 次。质量：5 个夹具共 52 个要点，Defuddle 与 Readability 都漏 0 个，噪声都只有长中文页面包屑里的"首页"。体积（最小化读页包 gzip -9）：Defuddle 91.9 KB，Readability 14.1 KB。注入加解析加分块 P95（ms，页面主环境）：长中文 21.3 / 9.0，短新闻 15.4 / 8.4，Using Fetch 37.9 / 19.5，HTML 元素表 58.1 / 28.6，Array 67.1 / 31.9（Defuddle / Readability）。两者 30 次都没有 >50ms 长任务。按规则 1 选 Readability：`@mozilla/readability` 0.6.0 进 perception 生产依赖并补进代码规范依赖表；Defuddle 从 perception 移除，只留作 bench 开发依赖以便复现对比，`verify-dist` 的 Defuddle 已知命中随之删除。生产 `reader.js` 14.23 kB gz，按规则 2 预算 16 kB 写进 size-limit。生产包经 `chrome.scripting` 读 1 万字中文夹具 P95 8.6ms（中位 6.4ms），按规则 3 门槛定为 P95 ≤ 150ms，第 14 步的 bench 卡住；其余夹具 P95 8.6 到 32.8ms。按规则 4 读页长任务只报数（本轮 0）。未决问题 1、3 关闭。另：表格分组时表头只计入第一组的锚点文本，后续组的锚点不再含页面上不相邻的表头 | claude（owner 授权） |
| 2026-12-17 | 阶段 2 第 5 步（claude 决定，owner 已授权）。按交接报告第 3 条把授权检查拆成一行 `func` 探针，`reader.js` 只在用户点"读取此页"时注入，标题与加载状态更新不再触发完整解析。锚点匹配一开始就忽略空白（块之间的空白在页面文本节点里不存在），失败再忽略大小写，比 §3.4 原文"先严格再放宽空白"更宽一步；锚点两端各取自单个块元素，终点跳过短于 12 字符的尾块（代码块的语言标签）。提取器在无正文时回显标题，这种结果按 `empty` 处理。`verify-dist` 增加已知命中登记（文件、命中串、来源），登记失效也报错；Defuddle 0.19.13 的 youtube embed 拼接登记为一项。注入加解析加分块的耗时与长任务放到第 6 步的对比工具里，在真实 Chromium 上一起测。5 个夹具见 `bench/fixtures/pages/README.md`：两篇自写中文页、三篇 MDN 页（CC-BY-SA 2.5）。 | claude（owner 授权） |
| 2026-12-17 | owner 于 2026-12-17 选定方案 A（加 `tabs`，按站点申请可选主机权限），未决问题 2 关闭。删去方案 B 的构建变体与分支代码，只产出一个 `chrome-mv3` 包；权限快照、`verify-dist`、size-limit、E2E 与[页面读取](../subsystems/page-reading.md)的手动清单只保留 A。实施改由 claude（Claude Code）在同一工作区与分支继续，owner 授权 claude 决定后续待定事项 | owner |
| 2026-12-16 | 阶段 1 第 3、4 步。两个生产包扫描均无须例外。额外权限、`eval`、网关地址分别使构建失败，打入 `zod/locales` 后高亮脚本达到 42.49 KB gzip，体积检查失败。核对了 [Playwright 扩展文档](https://playwright.dev/docs/chrome-extensions) 与 1.66.0 的 CDP 类型。实测可用 `Extensions.triggerAction` 打开真实面板并验证授权状态，补充 §6.1 的普通标签页检查。程序触发覆盖不了真实鼠标点击和原生权限弹窗。 | 实测记录，权限方案仍待定 |
| 2026-12-16 | 阶段 1 第 2 步。Playwright Chromium 160.0.8195.19 全新临时配置，CDP `Extensions.triggerAction` 触发 A/B 生产包的工具栏动作。两者初始均不可注入，A 可见 URL，B 不可见。动作后均可读，主机 `permissions.contains` 仍为 false。切站后 A 有授权按钮，B 提示点图标。再次触发后可读。`getContexts` 确认重复触发仍有一个 `SIDE_PANEL`，双窗口各有一个且切页互不影响。根目录 `reader.js` 用 `globalName: false` 返回标题和 `documentId`，再次注入未发现新增全局键。`highlight.js` 两次注入只注册一次，合法 ping 返回 pong。`storage.local` 在隔离脚本中不可读。未测试正文或 Chrome / Edge 真实鼠标点击与站点弹窗，见[人工清单](../subsystems/page-reading.md#验证)。 | 记录实测，A/B 待 owner 定 |
| 2026-12-16 | owner 同意，由 Codex 实施。分支 `HScarb/m0-impl` 开始阶段 1（`in-progress`）。确认 §1.2 的依赖与浏览器下限，授权与读页实验待定。 | owner |
| 2026-12-16 | 初稿（draft）：M0 的包划分、接口、seam、运行上下文、文件清单、14 步实施、验证、风险与未决问题 | 待 owner 检视 |
| 2026-12-16 | 按 claude 和 gpt 的检视修订（仍为 draft）。打开方式改为 `action.onClicked` 加 `sidePanel.open`，不用 `openPanelOnActionClick`，加无权限状态与真实点击实测，授权方案 A / B 列为待定；去掉常驻 content script，改为按需的 `reader.js` 与 `highlight.js`，读页前先限定范围并定降级，加 Defuddle 与 Readability 的对比；外发加 `guarded-fetch`（origin 与授权核对、禁止重定向）、换 origin 清 key、`storage.local` 访问级别，AI SDK 用 `fullStream` 和脱敏 `onError`、三种结果、有上限的重试与显式用量，Markdown 不加载远程图片，网关改由网络层断言保证；`PageDoc` 加 `snapshotId`，`Citation` 带锚点与摘录，运行号核对所有写回，撤销取消全部分组，流式中节流落盘，快照缓存限 3 份，会话键规范化，多窗口后写为准；预算分开列，长任务改用对照页差值与 trace，Event Timing 设 16ms 阈值，加故障构建自检，内存只出报告；消息列表改用 `content-visibility`，评测改在 Node 里跑，`estimateTokens` 移进 core，`ChatStore` 只留 idb，加删除测试；补质量测试与每次调用的记录；实施顺序重排为四个阶段、17 个提交，商店未公开安装单列为验收项；未决问题收敛为 4 个，其余由 claude 定下写进 §1.2 | 待 owner 检视 |
