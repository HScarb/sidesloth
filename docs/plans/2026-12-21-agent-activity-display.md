---
title: 展示 Agent 的动作：思考、过程与工作时长
status: in-progress
date: 2026-12-21
updated: 2026-12-21
owner: sidesloth owner
authors: [claude]
decided: 2026-12-21
supersedes: none
superseded-by: none
---

# 展示 Agent 的动作：思考、过程与工作时长

> 侧边栏现在只显示工具调用，模型的思考、步骤之间说的话、失败原因、上下文精简都看不到。本计划把 ZCode
> （`github.com/zai-org/ZCode`，Apache-2.0）对话界面里展示 Agent 过程的做法移植到侧边栏，尽量照搬它的代码与交互，
> 达到它的展示效果。共用一个分支、一个 PR，三个阶段分别验收。实现中如需偏离，先更新本文。

## 0. 定位

现状（`main` e011c88）：

| 内容 | 现在 | 位置 |
| --- | --- | --- |
| Agent 的思考 | 收到并存进会话记录，界面不画；每 50ms 把整段思考重新推送给面板 | `packages/core/src/agent.ts` 的 `stepReader`；`apps/extension/src/runtime/subscription.ts` |
| 步骤之间的话 | 所有 text part 用空行拼成正文，和工具调用的先后丢了 | `apps/extension/src/ui/MessageList.tsx` 的 `textOf` |
| 工具失败原因 | 只写"这一步未能完成"，只有成功的步骤能展开 | `apps/extension/src/ui/AgentSteps.tsx` |
| 读不了页面 | 工具返回 "Cannot read this page." 之类的文字，界面显示成"已读取" | `packages/core/src/agent-tools.ts` |
| 上下文精简 | 放不下时较早的工具结果被换成 "Tool result omitted"，超长重试时这一步被丢掉，都静默发生 | `projection.ts` 的 `contextFor`，`agent.ts` 的 `retry` |
| 工作时长 | 没有 | — |
| 问答、总结的思考 | 网关只取 `text-delta`，思考直接丢掉 | `packages/llm/src/gateway.ts` 的 `stream` |

目标：用户在侧边栏里随时看得出 Agent 正在做什么、做了多久、为什么停下；做完后过程收起成一行，不挤占回答。

## 1. 已定决策

| 项 | 决定 |
| --- | --- |
| 参照 | ZCode 的 v4 对话界面。照搬它的结构、规则、文案与样式；React 写法改成 Solid 2，Radix、`motion`、`lucide-react` 不引入 |
| 运行中的过程 | 展开，不可收起；连续的步骤收进一组，组头滚动显示当前在做的事；底部一行"工作中 · 1 分 5 秒" |
| 完成后的过程 | 收成一行"已工作 1 分 18 秒"，点开看全部；失败、停止、中断、没有最终回答时保持展开 |
| 思考 | 默认收起。思考中显示闪光文字"正在思考"加最新一行的预览；结束后显示"思考 持续了 N 秒"。展开为纯文本，不渲染 Markdown |
| 范围 | 三个阶段都做：界面、计时与提示、问答与总结的思考 |
| 许可证 | ZCode 是 Apache-2.0，可以移植；其中 `reasoning.tsx` 本身派生自 `vercel/ai-elements`（Apache-2.0）。移植的文件头写出处与"已修改"，`THIRD_PARTY_NOTICES.md` 增加"Ported code: ZCode"一节（同 magpie 的写法），附 ZCode 的版权行 `Copyright 2026 Z.AI Co., Ltd` |
| 多服务商计划 | §3.3 "界面不显示 reasoning part" 由本计划取代；回传给模型的规则不变 |
| 依赖 | 不新增。图标用本地 SVG，自己画一个"思考"图标 |

## 2. 范围

做：

- Agent 回答按 part 原顺序排成过程，最后一段文字是最终回答；过程完成后收起成工作时长。
- 思考块、连续步骤的分组与统计、工具行的动词与状态、失败原因、"工作中"状态行、上下文精简提示。
- 计时：本回合的有效工作时长（不含等待用户批准）与每段思考的时长，存进会话记录。
- 问答与总结的思考：流式显示，存进会话记录，不回传给模型。

以后做：单步的 token 用量与耗时（ZCode 也不在对话里显示，数据已在 `CallRecord`）。

不做：ZCode 的高速模式、引导消息分段、分享只读时间线、插件卡片、文件改动统计、连接重试提示（我们的网关只重试 1 次）、
跨挂载记住展开状态（我们的消息列表不虚拟化，组件不会被卸载重建）、收起展开的高度动画。

## 3. 设计

### 3.1 回合结构

移植 `packages/ui/src/v4/conversationTurnWorkSegments.ts` 的 `buildConversationTurnWorkSegments` 与
`resolveConversationTurnWorkStatus` 的规则，去掉引导消息分段（我们一个回合只有一段）。输入是助手消息的 parts 与 `TurnState`：

| 概念 | 规则 |
| --- | --- |
| 过程项 | 按 parts 原顺序：文字非空的 reasoning、非空 text、工具调用、`data-trimmed`。`step-start`、`data-sources`、`data-tabs`、`data-approval` 不显示 |
| 最终回答 | 回合不在 running / waiting，且最后一个过程项是 text 时，它就是最终回答。运行中不区分 |
| 过程的状态 | running（含 waiting）、completed（done、failed）、interrupted（stopped、interrupted） |
| 进行中 | reasoning 的 `state` 是 streaming、工具调用未结束，**且**回合是最后一条并处于 running 时才算进行中。停止、中断后留在记录里的 streaming 状态一律按已结束显示，不闪光 |
| 过程默认展开 | 运行中强制展开、不可收起（ZCode `ConversationTurnGroup.tsx` 的 `turnRunning` 分支）；完成后，没有最终回答，或状态是 failed / stopped / interrupted 时默认展开；其余默认收起 |
| 过程标题 | 只在不运行时显示，带下边线与右箭头：`已工作 {duration}`；没有时长时 `已处理`；stopped `已停止`；interrupted `已中断` |
| 中间的话 | 与最终回答用同一个 Markdown 组件和引用上下文，引用照常可点；颜色不变（ZCode 的 assistantText 行在过程里也是正文样式） |
| 复制按钮 | 只复制最终回答（ZCode `assistantCopyText` 的做法） |
| 批准卡片、失败卡片、继续按钮 | 保持现在的位置与行为，放在过程之后 |

**渲染为一个列表**：过程项与最终回答在同一个 `<For>` 里按 part 下标渲染，过程标题插在第一项之前；收起过程只隐藏过程项，
不把最终回答搬进或搬出另一个容器。这样回合结束时最终回答的 DOM 不重建，长 Markdown 不会在结束那一刻整段重新解析。

问答模式的回答没有过程，只在正文上面放思考块（§3.6）。

### 3.2 思考块

移植 `components/ai-elements/reasoning.tsx`（`Reasoning`、`ReasoningTrigger`、`ReasoningContent`、
`shouldAutoCollapseReasoning`、`resolveReasoningStreamingSummary`、`getReasoningSummaryMaskStyle`）与
`mentions/components/scrollMask.ts`（`useBottomFollowingScroll` 与遮罩计算）。

- 文字为空的 reasoning part 不显示（OpenAI Responses 的推理项常常只有加密内容、没有文字）。ZCode 只在流式时隐藏空的，
  我们一律隐藏。
- 默认收起，没有自动展开。进行中变为结束时，如果用户从没点过它，就自动收起。
- 标题：图标（静态）+ 文字。进行中且收起：闪光的"正在思考"，后面一行预览，取最后一个非空行；预览单行不换行，
  超出宽度时滚到末尾，两端 16px 渐隐遮罩。预览换行时用 §3.4 的滚动文字切换。结束：`思考` + 次要色的
  `持续了 {seconds} 秒`；没有时长时 `持续了几秒`。悬停时显示右箭头，展开时箭头转 90°。
- 展开：左边线加缩进，`max-h-60` 内部滚动，上下滚动遮罩，用户没往上翻时跟随到底。正文纯文本
  `whitespace-pre-wrap`，复用现有的 `ToolText` 分片，避免长思考一次布局卡住。
- 收起时不挂载正文（ZCode 为高度动画延迟 300ms 卸载，我们没有高度动画，立即卸载）。
- 时长：结束的读 `metadata.work.thoughts`（§3.7）；进行中且展开时，按面板看到它开始的时间每秒刷新（ZCode 的
  `startTimeRef` 做法）。向上取整到秒、至少 1 秒。
- 预览取最后一行时从末尾 `lastIndexOf("\n")` 往前找，不像 ZCode 那样每帧 `split` 整段文本。

### 3.3 连续步骤的分组与工具行

移植 `v4/conversationAssistantWorkItems.ts` 的 `groupConsecutiveAssistantSummaries`、
`formatAssistantSummaryStatistics`、`getActiveAssistantSummaryItem`，以及 `ToolCallBlocks/ToolSummaryRow.tsx` 的
`ToolSummaryRow`、`ConsecutiveSummaryGroup` 和 `ToolCallBlocks/ToolLayout.tsx` 的摘要行规则。替换现在的
`AgentSteps.tsx`（批准卡片 `ApprovalCard` 原样保留）。

分组：

- 连续的思考与工具调用合成一组；非空 text 与 `data-trimmed` 是边界。只有一项的组直接画那一项。组以第一项的
  part 下标为 key，组变长时不重建（ZCode 的 `useContinuousGroupKeys` 是为分页补旧消息准备的，我们不需要）。
- 组默认收起。收起时显示统计：运行中 `查阅 {count} 项`，完成后 `已查阅 {count} 项`（数工具调用次数）；只有思考的组写
  `思考`。我们只有一类工具，不需要 ZCode 的图标优先级，组图标固定用 `tabs`。
- 组是回合正在进行的尾组、且回合在运行时，收起的组头改为显示当前进行中那一项的摘要（思考块的标题或工具行），
  进行中的项变化时用滚动文字切换；尾组暂时没有进行中的项时统计文字闪光。
- 展开的组：左导线、`ml-2 pl-4`，最高约 16 行，内部滚动并跟随到底，组内思考去掉自己的左边线与图标。

工具行（`ToolSummaryRow`）：图标、动词（进行中闪光，否则次要色）、主文字、次文字、状态词、悬停才出现的右箭头。
整行是 `<button>`（ZCode 因为摘要里嵌了文件按钮才用 `div role=button`，我们没有）。

| 工具 | 动词（进行中 / 结束） | 主文字 | 次文字 | 图标 |
| --- | --- | --- | --- | --- |
| `list_tabs` | 正在列出 / 已列出 | 本窗口的标签页 | — | `tabs` |
| `read_tab` 无 `query` | 正在读取 / 已读取 | 标签页标题 | `第 N 部分` | `page` |
| `read_tab` 有 `query` | 正在查找 / 已查找 | 查找词 | 标签页标题 | `search` |

状态词只在非成功时显示（ZCode `v4/toolCallRowAdapter.ts` 的映射）：等待批准 `等待中`（图标换 `lock`），
`output-error` 与读不到页面（§3.7 的 `toolFailed`）`执行失败`，`output-denied` 与用户跳过 `已拒绝`，
回合停止时未结束的 `已停止`。

展开详情（ZCode `ToolCallBlocks/renderers/fallback.tsx` 的布局）：成功时标题 `结果`，正文沿用现在的 `detail()`；失败时标题 `错误`，
正文是 `errorText` 或工具返回的文字，右上角复制按钮（`复制` / `已复制`）。没有内容时 `暂无结果`。ZCode 把失败原因
挂在悬停提示上，侧边栏窄、触屏也要能看，改为展开显示。

保留现有的 `data-steps`（过程标题与组头）、`data-step`（工具行）、`data-step-detail`（详情）属性，
`bench/perf/stream.ts`、`bench/perf/runtime.ts`、`e2e/runtime.spec.ts` 只需按新结构调整点击顺序。

### 3.4 状态行、计时、滚动文字与闪光

- 状态行：移植 `components/ai-elements/chat-loading.tsx` 的 `ChatLoading`，`role="status"`，图标用现有的 `run-dot`，
  不搬 orb 动画。内容 `工作中` 闪光 + 等宽数字的计时，格式 `formatRunningWorkDuration`（`1 分 5 秒`）。
  只在最后一个回答处于 running 时显示；waiting 时隐藏（`chatLoadingVisibility.ts`）。它取代现在的"正在想先做什么"
  和折叠行里的"第 N 步"。
- 完成时长：`formatConversationWorkDuration`，最多两段（`1 分 18 秒`、`1 时 3 分`），至少 1 秒，中文单位前有空格。
- 时钟：`MessageList` 持有唯一一个 1 秒的定时器，只在最后一个回答 running 时开，停止、等待、切换会话、关闭面板
  时撤销（`onSettled` 返回清理函数）。已完成的回合不读它。运行中的时长 =
  `work.activeMs + (Date.now() - metadata.updatedAt)`（§3.7）。
- 滚动文字：移植 `ToolCallBlocks/QueuedSummaryContent.tsx` 的排队规则：300ms 滑入、停留 500ms，最多排 2 条，
  同 key 的更新原地替换，定时器晚到超过 250ms 时丢掉过期的只播最新一条，`prefers-reduced-motion` 时直接替换。
  动画用 Web Animations API（`element.animate`），不用 `motion`。
- 闪光文字：移植 `styles.css` 的 `.animated-gradient-text` 与 `gradient-flow` 关键帧，改名 `.shimmer`，强色用烟灰
  色板的 `ink`，弱色是 `ink` 的 22% 透明度；`prefers-reduced-motion` 时不动。

### 3.5 上下文精简提示

`agent.ts` 在 `contextFor` 省略了较早的工具结果（精简投影，或超长后的重试）时，往 parts 里追加一条
`data-trimmed`（没有数据），界面画成居中的分隔线（ZCode `ConversationShareReadonlyTimeline.tsx` 的压缩提示样式），
文案 `上下文过长，已省略较早读到的页面内容`。`projection` 忽略它，不发给模型。一个回合最多一条。
`contextFor` 的返回值改为同时告诉调用方是否省略了内容。

### 3.6 问答与总结的思考

- `packages/llm`：`LlmEvent` 增加 `{ type: "reasoning"; text: string }`，`stream` 把 `reasoning-delta` 转出来。
  只有 `reasoning: true` 的调用会有（问答回答、总结最后一步）。`firstTokenMs` 的含义不变（第一个正文 token）。
- `packages/core`：`AnswerEvent` 增加同样的 reasoning 事件，`ask` 与 `summarize` 原样转出。
- `apps/extension/src/runtime/execute.ts`：parts 变为 `[sources, reasoning, text]`，第一个正文片段到达时 reasoning 的
  state 改为 done。与 Agent 的思考一样不设长度上限，受会话记录现有的上限约束。问答思考不回传给模型（问答的历史
  `historyOf` 只取文字）。
- 界面：正文上面放 §3.2 的思考块；思考进行中时，它取代"正在回答…"那一行。

### 3.7 数据与契约变化

| 变化 | 位置 | 阶段 |
| --- | --- | --- |
| 推送给面板的增量：reasoning part 与 text 一样只发新增的后缀（`Change` 的 `text` 适用于任何带 `text` 的 part） | `runtime/subscription.ts`、`chat/stream-text.ts` | 1 |
| 助手元数据增加 `work?: { activeMs: number; thoughts: number[] }`。`activeMs` 是截至 `updatedAt` 的有效工作时长；`thoughts[i]` 是第 i 个 reasoning part 的时长（毫秒） | `packages/core/src/chat.ts`、`chat-schema.ts` | 2 |
| 运行时每次写元数据时，如果上次写入之后一直在执行，`activeMs += now - 上次的 updatedAt`；从等待恢复执行时只更新 `updatedAt`。service worker 重启时不补算，最多少算最后一步 | `apps/extension/src/runtime` | 2 |
| 运行时从收到的 parts 里记下每个 reasoning part 第一次出现与变为 done 的时间，写进 `thoughts`；parts 因重试变短时同步截短。core 的接口不变 | `apps/extension/src/runtime` | 2 |
| 新的 data part `data-trimmed` | `ChatDataParts`、`chat-schema.ts`、`projection.ts`、`agent.ts` | 2 |
| core 导出 `toolFailed(part)`：`read_tab` 的结果里没有 `<page>` 围栏就是没读到；工具返回给模型的文字不变 | `agent-tools.ts` | 2 |
| `LlmEvent`、`AnswerEvent` 增加 reasoning 事件 | `packages/llm`、`packages/core` | 3 |

新字段都是可选的，旧会话记录照常打开，只是没有时长。存储的变化（问答思考、时长）写进[隐私说明](../privacy.md)：
都只存在本机。

### 3.8 移植清单与文件

新代码放在 `apps/extension/src/ui/work/`，纯函数一个模块，组件三个：

| 我们的文件 | 来自 ZCode（`packages/ui/src/`） | 改了什么 |
| --- | --- | --- |
| `work.ts`（纯函数） | `v4/conversationTurnWorkSegments.ts`、`v4/conversationAssistantWorkItems.ts`、`lib/workDuration.ts`、`v4/conversationWorkDuration.ts`、`v4/chatLoadingVisibility.ts`、`ToolCallBlocks/QueuedSummaryContent.tsx` 的排队函数 | 一个回合一段；只有一类工具；用我们的 `msg()` |
| `Reasoning.tsx` | `components/ai-elements/reasoning.tsx`、`mentions/components/scrollMask.ts` | Solid 2；去掉 Radix、高度动画与分组预览上下文；空思考不显示；预览取最后一行不再 split |
| `Steps.tsx` | `ToolCallBlocks/ToolSummaryRow.tsx`、`ToolLayout.tsx`、`ToolCallBlocks/renderers/fallback.tsx`、`QueuedSummaryContent.tsx` 的组件 | 失败原因展开显示；整行用 `<button>`；Web Animations API 取代 `motion` |
| `Work.tsx` | `v4/ConversationTurnGroup.tsx` 的过程标题与展开规则、`components/ai-elements/chat-loading.tsx` | 一个列表渲染过程与回答；用 `run-dot` |
| `ui/styles.css` 的 `.shimmer` | `styles.css` 的 `.animated-gradient-text` | 烟灰色板 |
| `_locales/zh_CN`、`_locales/en` | `i18n/locales/zh-CN.ts`、`en-US.ts` 的对应文案 | 键名改成我们的风格；删掉不再使用的 `step_*`、`agent_start` 等键 |

每个移植的文件开头写：派生自 ZCode 的哪些文件、Apache-2.0、已修改；`Reasoning.tsx` 再写一行 vercel/ai-elements 的出处。

## 4. 性能

- 收起的思考、组、过程、工具详情都不挂载内容；已完成回合的过程默认收起，历史消息只多一行标题。
- 回合结束时最终回答不重建（§3.1）。
- 流式更新仍是每帧最多刷新一次；思考预览只扫描文本末尾；思考只推送增量（§3.7）。
- 闪光动画同时最多出现在当前进行中的项和状态行两处；减少动画时关闭。`pnpm bench` 的长任务仍须为 0。
- 定时器：面板一个 1 秒时钟（只在运行时），展开且进行中的思考各一个；都在 `onSettled` 撤销，纳入"开关面板 20 次后
  无残留"的检查。
- 体积：侧边栏预计 +5～8 kB gz（目标，尚未实测），PR 写 `pnpm size` 前后数字。

## 5. 测试

- 单元（`work.ts`）：最终回答判定、各状态的默认展开与标题、停止后的 streaming 状态不算进行中、空思考不显示、分组边界、
  统计、进行中的项、两种时长格式（0、59.5 秒、1 小时）、滚动文字的排队规则、预览取最后一行。
- 组件（改写 `ChatView.test.tsx` 里 `AgentSteps` 的用例）：思考进行中显示预览、结束自动收起、用户点过后不自动收起；
  运行中过程展开且有状态行，等待批准时状态行隐藏；完成后收起成"已工作"；失败行可展开看错误；复制只复制最终回答；
  回合结束时最终回答的节点不变；切换会话与停止后迟到的增量不写进旧回答。
- runtime：reasoning 增量只发后缀；`work` 的结算（执行、等待、继续、停止）；重试后 `thoughts` 截短。
- core：`data-trimmed` 在省略内容时追加一次，且不进 `projection`；`toolFailed`。
- llm：录下的真实流里 `reasoning-delta` 转成 reasoning 事件（`protocols.test.ts` 的夹具）。
- E2E 与 bench：`e2e/runtime.spec.ts`、`bench/perf/stream.ts`、`bench/perf/runtime.ts` 按新结构调整；加一条问答思考块的
  回放用例。

## 6. 路线图

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| 1 界面 | §3.1 到 §3.4 的界面与移植（时长显示"持续了几秒"、"已处理"）；reasoning 增量推送；失败行展开看 `errorText`；复制只取最终回答；第三方声明；[侧边栏参考](../subsystems/sidepanel-chat.md)同步 | 只改 `apps/extension`、`bench` 与文档；`pnpm check`、`test`、`build`、`test:e2e`、`size`、`bench` 通过；手动看过 Chrome 与 Edge |
| 2 计时与提示 | §3.5 与 §3.7 的 `work`、`data-trimmed`、`toolFailed`；[Agent 运行时参考](../subsystems/agent-runtime.md)同步 | 新旧会话记录都能打开；等待批准的时间不计入；同上的检查 |
| 3 问答与总结的思考 | §3.6；[模型网关参考](../subsystems/model-gateway.md)、[固定流程参考](../subsystems/fixed-flows.md)、[隐私说明](../privacy.md)同步 | 真实推理模型手动验证一次问答与长页总结；同上的检查 |

## 参考

- ZCode：`github.com/zai-org/ZCode` v4.2.0，文件见 §3.8。
- [多服务商计划 §3.3](2026-12-21-multi-provider-settings.md)：reasoning 回传规则。

## 未决问题

| 问题 | 出处 | 谁定 |
| --- | --- | --- |
| 无 | — | — |

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-21 | 确认修订稿，按三个阶段实施 | owner 在会话中要求开始实现、提交并推送 |
| 2026-12-21 | 在 `sidepanel/agent-activity` 开始实施 | 同上 |
| 2026-12-21 | `gateway.test.ts` 的工具异常 SSE 回放经过真实 SDK 流，`redactToolErrors: true` 得到 `An error occurred.`，详情用本地化的“执行失败”，不放开脱敏 | 按 §3.3 |
| 2026-12-21 | 初稿：运行中展开过程、三阶段都做、尽量照搬 ZCode | 待 owner 同意 |
| 2026-12-21 | 自检后修订：过程与回答在一个列表里渲染，结束时回答不重建；停止后残留的 streaming 状态不闪光；空思考不显示；思考增量推送提前到第一阶段；计时去掉 `since`，用 `updatedAt` 推算，思考时长由运行时记录，core 接口不变；两种精简提示合成 `data-trimmed`，文案按 `contextFor` 的实际行为改写；读不到页面按 `<page>` 围栏判定；问答思考不设上限；保留 `data-step*` 属性；文件合并为一个纯函数模块加三个组件；补上文档同步、旧文案清理与 E2E、bench 的调整 | 待 owner 同意 |
