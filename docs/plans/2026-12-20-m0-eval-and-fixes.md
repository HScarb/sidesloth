---
title: M0 真实模型评测与技术栈调整 §5 的四个问题
status: done
date: 2026-12-20
updated: 2026-12-20
owner: sidesloth owner
authors: [claude]
decided: 2026-12-20
supersedes: none
superseded-by: none
---

# M0 真实模型评测与技术栈调整 §5 的四个问题

> 来源：owner 2026-12-20 提供了一个模型服务，要求完成 M0 剩下的验收项和
> [技术栈调整](2026-12-20-stack-review.md) §5 列出的问题。实现中如需偏离，先更新本文并取得 owner 同意。

## 0. 定位

M0 还差三项验收：商店未公开安装、真实模型评测、Chrome / Edge 真实点击的手动清单
（[M0 计划](2026-12-16-m0-code-structure.md)进度行与 [AGENTS.md](../../AGENTS.md)）。现在有了模型服务，真实模型评测
可以做了。技术栈调整 §5 记了四个从源码推断的问题，2026-12-20 逐个读代码确认都存在。

## 1. 已定决策

| 项 | 决定 | 状态 |
| --- | --- | --- |
| 评测用的模型 | DashScope 的 OpenAI 兼容接口 `https://dashscope.aliyuncs.com/compatible-mode/v1`，模型 `deepseek-v4.1-flash-1214`，不配便宜模型（便宜层用主模型） | owner 已定 2026-12-20 |
| key 的处理 | 只在运行命令时通过环境变量 `SIDESLOTH_EVAL_API_KEY` 传入；不写进任何文件、提交、日志或回复。每次提交前用 `git grep` 搜 key 前缀确认不在。key 已经出现在对话里，完成后建议 owner 轮换 | owner 已定 2026-12-20 |
| 手动清单 | 这次不做，留待以后（真实工具栏点击与授权弹窗 Playwright 应答不了） | owner 已定 2026-12-20 |
| 提交方式 | 直接提交到 `main` 并推送，不走 PR；一个提交一个目标，提交正文写验证记录；每次推送后看 CI | owner 已定 2026-12-20 |
| 商店未公开安装 | 不在本计划内，等开发者账号 | 沿用 M0 计划 |

## 2. 范围

做：§3 真实模型评测（含修复评测脚本的一个错误），§4 的四个问题 A–D。

不做：

- Chrome / Edge 手动清单、商店未公开安装。
- 评测的对照基线（Codex 浏览器工具、agent-browser、Playwright MCP 扩展模式），按 M0 计划 §6.5 由独立检视者做。
- 把 [model-gateway.md](../subsystems/model-gateway.md) 里手写的流式夹具换成录制的原始 SSE：评测只录文本，录原始字节是另一件事。
- 评测报告的"Human verdict"一行，按 M0 计划由检视者填。
- 只为这一家服务商改产品代码。

## 3. 真实模型评测（M0 验收第 1 类任务）

### 3.1 修复评测脚本

[bench/eval/main.ts](../../bench/eval/main.ts) 的 `guardedFetch`（约第 70 行）在调用时才取 `globalThis.fetch`，而这时全局
`fetch` 已经被换成拒绝并记录的桩（约第 181 行）。结果是真实模型模式下每个请求都被拒绝、记为意外请求；回放模式不发请求，
所以一直没暴露。

- 改法：`guardedFetch` 用替换前保存的 `originalFetch`（约第 179 行），而不是当时的 `globalThis.fetch`。
- 验证：旧代码上真实模式的报告里意外请求 100%；改后请求能到达服务商，夹具站点以外仍为 0。
- 提交：`bench: real-model eval sends to the provider instead of the stub that rejects everything`。

### 3.2 先冒烟，再全量

1. 只跑一个用例：`SIDESLOTH_EVAL_BASE_URL`、`SIDESLOTH_EVAL_API_KEY`、`SIDESLOTH_EVAL_MODEL` 作为命令行环境变量，运行
   `node bench/eval/run.ts`。核对两件事：
   - 服务商是否接受网关发出的 `stream_options.include_usage` 与 `max_tokens`；不接受会表现为 `bad-request`。
   - 模型是否带思考内容、把 1500 token 的回答预算耗掉（网关只取正文增量）。如果是，如实写进报告与未决问题，不为此改产品代码。
2. 全量：`node bench/eval/run.ts --record`，5 个用例 8 轮，生成 `bench/eval/reports/2026-12-20-real.md` / `.json` 和
   `bench/eval/web-qa/replays/*.json`。报告与回放都提交（内容是模型输出，不含 key）。
3. 报告生成文字里"真实模型待提供 key 后运行"一类的说法（`main.ts` 约第 281 行）按现状改掉。

### 3.3 文档

- [perf-bench.md](../subsystems/perf-bench.md) 的评测一节写上真实模型的结果与报告链接。
- [M0 计划](2026-12-16-m0-code-structure.md)：进度行改为真实模型评测已完成，商店安装与手动清单仍未完成；变更记录加一行。
  M0 计划状态保持 `in-progress`。
- [AGENTS.md](../../AGENTS.md) "当前处于 M0 收尾"一段删去"真实模型评测（等 key）"。
- 提交：`bench: first real-model web QA eval report`。

## 4. §5 的四个问题

每个问题一个提交：先写一条在旧代码上失败的测试并记下失败输出，再改代码；`pnpm check`、`pnpm test`、`pnpm build` 通过后提交、
推送。改完把技术栈调整 §5 对应一行的状态改为"已修复（提交号）"，[sidepanel-chat.md](../subsystems/sidepanel-chat.md) 的验证
一节加上新测试。

### A. 设置页可能把旧服务商的 key 存给新 origin

- 原因：[SettingsView.tsx](../../apps/extension/src/ui/SettingsView.tsx) 的 `entered()` 在 key 输入框留空时复用
  `saved().apiKey`，不看 origin 是否变了；`saveProvider` 里的跨 origin 清 key 依赖再读一次设置，这次读取失败时 `previous`
  为 `null`，检查被跳过，旧 key 被存给新 origin，之后 guarded-fetch 会把它发过去。只有 UI 知道 key 是复用的还是用户新填的。
- 改法：只有 `originOf(saved.baseURL) === originOf(form.baseURL)` 时才复用旧 key，否则为空，并沿用现有的
  `settings_key_cleared` 提示。`saveProvider` 的 `moved` 检查保留为第二道防线；不改成"设置读不出就拒绝保存"，否则存储损坏的
  用户无法通过重新保存恢复。
- 测试（`SettingsView.test.tsx`）：加载完成后把 base URL 改成另一个 origin、key 留空，让 `storage.local.get` 失败一次，提交，
  断言存下的 `apiKey` 为空。

### B. "删除全部对话"不影响正在运行的聊天

- 原因：`SettingsView.clearChats` 另建一个 `ChatStore` 清库，和 [chat.ts](../../apps/extension/src/chat/chat.ts) 之间没有任何
  通道。清完之后：内存里的消息还在，下一次提问会把已删除的问答作为历史发给模型；进行中的流、延迟保存、停止与新消息会把记录
  写回，下次打开该页时重新出现；进行中的历史加载也可能把旧消息放回界面。每个窗口一个侧栏，另一个窗口的面板同样不知道。
- 改法：
  - `createChat` 加 `clearAll()`：结束当前运行（中止请求、停止帧缓冲，`live` 置空、不写 stopped 记录）、取消延迟保存、作废进行中的
    历史加载、清空内存消息与错误，然后用同一个 `deps.store` 清库，再重新打开当前页的会话（重建会话记录）。
  - 用 `BroadcastChannel("sidesloth-chats")` 通知其他面板：清完后发出 `cleared`，其他面板的聊天收到后只重置内存状态、不再清库。
    订阅放在 `onSettled` 里，清理时关闭。
  - [App.tsx](../../apps/extension/src/ui/App.tsx) 给 `SettingsView` 传 `onClearChats`，设置页调用它，不再自己建 `ChatStore`。
- 测试（`chat.test.ts`）：清空后下一次提问不带历史；忽略中止信号的流在清空后不把记录写回（原始记录为空）；共用一个库的两个
  聊天实例，一个清空后另一个的内存消息也清空。`SettingsView.test.tsx` 跟着新 prop 调整。

### C. 同一毫秒生成的一问一答，重开后可能顺序颠倒

- 原因：`addMessage` 的 `createdAt` 取 `now()`，问题和回答几乎总在同一毫秒；[chat-store.ts](../../apps/extension/src/platform/chat-store.ts)
  的 `open()` 只按 `createdAt` 排序，相同时保留索引顺序，也就是随机 UUID 的顺序。约一半概率回答排在问题前，界面顺序错，`turns()`
  也会把问答配错、丢掉最后一问。
- 改法：
  - `createChat` 里让 `createdAt` 严格递增：取 `now()` 与上一次加 1 中较大的一个。
  - `open()` 排序时 `createdAt` 相同的，问题排在回答和总结之前，已存的数据也能纠正。
  - 不加字段，不改库版本。
- 测试：`chat-store.test.ts` 里 id 为 `z` 的问题与 id 为 `a` 的回答 `createdAt` 相同，`open()` 返回问题在前；`chat.test.ts` 的
  `setup()` 加 `now` / `newId` 覆盖，固定时间并让回答的 id 排在前面，重开后顺序正确、追问配对正确。

### D. 流开始前撤销授权或开始新的运行，空回答停在 streaming

- 原因：`runFlow` 先加入状态为 streaming 的回答并保存，然后等 `deps.flows()`（生产里是动态导入）；`live` 要到 `stream()` 里才设置，
  这段时间里 `endRun`（撤销授权、切换页面、再点一次总结）不知道这条消息，界面上留下一个没有"已停止"提示的空回答，库里也是
  streaming，重开时才被修成 stopped。Solid 1 版本同样如此。
- 改法：回答加入后立即把它设为 `live`。
- 测试：`setup()` 加 `flows` 覆盖，用 `gated()` 卡住 `flows`，撤销授权后放行，界面与原始记录都是 stopped。

## 5. 验证

- 每个修复：新测试在旧代码上失败（记下输出），改后通过；`pnpm check`、`pnpm test`、`pnpm build` 通过；`git status --porcelain`
  干净；`git grep` 搜不到 key 前缀。
- B 与 D 改了侧栏行为，再跑 `pnpm test:e2e` 与 `pnpm bench`。本机还没有 Playwright 需要的 Chromium 1259 时，临时指向已装的
  Chromium 1243 跑，改动不提交；以 CI 为准。
- 每次推送后通过公开 API 读 CI 结果并报告。

## 未决问题

| 问题 | 出处 | 谁来定 |
| --- | --- | --- |
| 评测报告的人工结论 | M0 计划 §6.5 | 独立检视者 |
| 对照基线评测 | M0 计划 §6.5 | 独立检视者 |
| 手写流式夹具换成录制的原始 SSE | model-gateway.md | 以后单独做，owner 定 |
| Chrome / Edge 手动清单、商店未公开安装 | M0 计划 | owner |
| 评测模型带思考内容（`reasoning_content`，计入 `max_tokens`），长中文页总结的 1500 token 回答预算被耗掉、回答截断（[报告](../../bench/eval/reports/2026-12-20-real.md)）。是否为思考型模型调整网关（例如关闭思考、单独给思考留预算、把思考计入进度显示） | §3.2 | owner |

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-20 | 初稿。评测模型、key 的处理、跳过手动清单、直接提交 `main` 由 owner 当日确定 | owner（§1 各项）；其余待确认 |
| 2026-12-20 | owner 同意全文，开工（直接在 `main` 上提交）；状态改为 in-progress | owner |
| 2026-12-20 | 全部完成，状态改为 done。提交：评测脚本 9573c4a，评测报告 8bf708e，A 9007375，B c4fad0b，C 62eb2c4，D 21cebe5。与计划的出入：§3.2 的冒烟没有用 `run.ts` 只跑一个用例（脚本没有选用例的开关，为此加参数超出范围），改为直接发一个与网关同形的流式请求看原始 SSE，核对的两件事相同；评测结果 7/8，失败原因是思考内容耗掉回答预算，写进报告与未决问题。B 中其他面板收到 `cleared` 后按计划只清内存、不重建会话记录，它们之后保存的消息要等该页再次打开时才有会话记录。本机 `pnpm test` 会把 `.gitignore` 里的 `references/` 下的测试也跑进去（根部 `vitest run scripts` 按路径子串匹配），验证时排除了它；CI 没有这个目录。结果见 [perf-bench](../subsystems/perf-bench.md#评测第-1-类任务不进-ci) 与 [sidepanel-chat](../subsystems/sidepanel-chat.md#验证) | claude（owner 授权） |
