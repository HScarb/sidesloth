---
title: 安装时的站点访问权限与多标签页引用
status: in-progress
date: 2026-12-21
updated: 2026-12-21
owner: sidesloth owner
authors: [claude]
decided: 2026-12-21
supersedes: none
superseded-by: none
---

# 安装时的站点访问权限与多标签页引用

> 来源：owner 在 2026-12-21 的讨论与[交互原型](../design/prototypes/2026-12-21-tab-references.html)。
> 范围：站点访问从"按 origin 运行时申请"改为"安装时声明全站"；在输入框里用 `@` 引用本窗口的其他标签页，问答一起读，
> Agent 直接知道它们的编号。视频引用（YouTube / B 站字幕）不在本计划内，留给 M1。
> 实现中如需偏离，先更新本文，在变更记录里写明并取得 owner 同意。

## 0. 定位

现在每遇到一个新站点就要授权一次，点工具栏图标得到的 `activeTab` 一换页面就失效。只读当前页时还能忍受，引用多个标签页后
授权框会成倍出现。对照的 read-frog 在 manifest 里声明 `host_permissions: ["*://*/*"]`，只在安装时确认一次，之后不再询问。

这次交付给用户的变化：

- 安装时确认一次"读取和更改您在所有网站上的数据"，之后读页、引用其他标签页、访问模型服务商都不再弹授权框。
- 输入框里输入 `@` 或点 `+`，从本窗口的标签页里选几个一起问；回答的引用能点回对应标签页并高亮。

## 1. 已定决策

| 项 | 决定 |
| --- | --- |
| 站点访问 | manifest 声明 `host_permissions: ["https://*/*", "http://*/*"]`，删去 `optional_host_permissions`。取代 [M0 计划](2026-12-16-m0-code-structure.md)里方案 A 的"首次读某站点时按 origin 申请"。`tabs`、`activeTab` 保留：用户收回网站访问后，点工具栏图标仍能临时读当前页（owner 2026-12-21 选定） |
| 运行时授权 | 保留为兜底：用户可以在浏览器的扩展菜单里把网站访问改成"点击时"或"在特定网站上"，这时沿用现在的"授权此站点"、Agent 的"允许"与 `permissions.request`，只申请单个 origin |
| 注入方式 | 不变：manifest 不声明 `content_scripts`，打开侧边栏或发起任务时才用 `chrome.scripting` 注入；不用时 0 注入、0 轮询 |
| Agent 读取 | 读取本窗口的其他标签页不需要确认；`list_tabs` 发完整网址（owner 2026-12-21 选定，不考虑这两项的隐私影响） |
| 引用入口 | 方案一：在词首输入 `@` 或全角 `＠`，或点 `+`，向上展开浮层，交互与模型菜单一致。输入法组字时不触发 |
| 选择行为 | `@` 打开时像"提及"：Enter 或点击选一个就收起，并删掉 `@` 和筛选词；没有匹配项时 Enter 照常发送。`+` 打开时可以连续勾选，Esc 或点外面关闭 |
| 呈现 | 每个引用一个标签：当前页标签（跟随活动标签页，可移除）在前，其他标签页按添加顺序排在后面。标签用域名首字母，不显示网站图标。引用栏最多两行，标题截断 |
| 上限 | 每条消息最多 5 个页面，包括当前页。常量 `MAX_PAGES`，到上限后其余项置灰并说明 |
| 范围 | 只列发消息窗口的标签页。非 HTTP(S) 页和扩展商店置灰，标"不支持" |
| 授权时机 | 兜底授权在选中带锁的标签页时请求，拒绝就不加入 |
| 发送后 | 其他标签页的引用保留，用于追问；当前页照旧在发送成功后附回。新对话、切换对话时清空 |
| 休眠标签页 | 可以选，标"发送时加载"；发送后由后台加载，等到 `complete` 或 15 秒 |
| 总结按钮 | 只有当前页一个引用时显示"总结此页"；有其他标签页的引用时隐藏，用户直接提问 |

## 2. 范围

**这一版做：**

- manifest 改动，以及随之改动的权限快照、`verify-dist`、E2E 与文档。
- 输入框的引用栏与 `@` 浮层；用户消息保存多个页面；问答模式读取多个页面，按页轮流取段落，引用跨页编号。
- Agent 模式的用户消息里列出所有引用页面的 `tabId`、标题和网址，模型按需调用 `read_tab`。

**以后做：** 视频引用（M1，`packages/adapters`）；按最近访问排序（`tab.lastAccessed` 需 Chrome 121，最低版本是 116）；
跨窗口引用；网站图标（需 `favicon` 权限）。

**不做：** 在 textarea 里插入内联 token 或改用 contenteditable（输入法、撤销、粘贴问题多，性能差）；选择标签页时预读正文；
Agent 运行前替模型预读引用页面（模型自己调用 `read_tab`，和 read-frog 的 `read_page` 一样按需读取）。

## 3. 设计

### 3.1 manifest 与权限检查

- [WXT 配置](../../apps/extension/wxt.config.ts)：`host_permissions` 写两条全站模式，删去 `optional_host_permissions`
  和 `e2e` 模式里单独加的 `host_permissions`。
- [权限快照](../../apps/extension/manifest.permissions.json)同步更新。[verify-dist](../../scripts/verify-dist.ts) 现在禁止出现
  `host_permissions`，改为只允许与快照完全一致的值；仍禁止 `content_scripts`、`web_accessible_resources`、`debugger`。
- [page-access](../../apps/extension/src/platform/page-access.ts)、[agent-tabs](../../apps/extension/src/platform/agent-tabs.ts)、
  [settings](../../apps/extension/src/platform/settings.ts) 的 `permissions.contains` / `permissions.request` 逻辑不改：
  用户收回网站访问后，它们是唯一的恢复路径。正常情况下 `contains` 返回 `true`，界面不再出现授权按钮。
  Agent 的"不确认读取"和"完整网址"也因此不用改代码：现有逻辑只对未授权的标签页要求确认、去掉查询参数。
- read-frog 同样保留了从面板点击中 `permissions.request({ origins })` 的兜底，并注明限制过站点的用户仍可放行单个站点。
  我们仍在 Chrome 与 Edge 各实测一次：收回全站访问后 `permissions.contains` 的返回值，以及 `permissions.request` 能否拿回单个 origin。
- E2E：[panel.spec](../../apps/extension/e2e/panel.spec.ts) 现有的"未授权时显示授权按钮""工具栏图标只授权所选页面"依赖测试构建
  只授权夹具站点。全站权限下这些前提不成立，改为断言"打开面板后不需授权即可读页"；未授权的分支由单测（假的 `permissions`）覆盖。

### 3.2 存储与消息

- 用户消息的 `data-page` 部件从最多 1 个改为最多 `MAX_PAGES` 个，[chat-schema](../../apps/extension/src/platform/chat-schema.ts)
  的 `userParts` 上限随之改为 `1 + MAX_PAGES`。部件的字段不变，顺序就是发送顺序（当前页若附带则在第一个）。旧记录在新 schema 下仍然有效，
  不需要升级存储。
- 总结（`kind: "summary"`）仍然要求恰好一个页面。
- 面板发往后台的发送消息（[protocol](../../apps/extension/src/platform/protocol.ts)）里的单个页面改为页面数组，同样校验上限。
- 回答的 `pageError` 保留，含义改为"全部页面都没读到"。部分失败时照常回答，新增 `skippedPages: { tabId, title, error }[]`，
  回答下方列出没读到的页面和原因。

### 3.3 面板

- [ChatState](../../apps/extension/src/chat/types.ts) 在 `includePage` 之外加 `refs: PageRef[]`（其他标签页，按添加顺序）。
  实际发送的页面 = 当前页（若附带）加 `refs` 中不等于当前页的项，最多 `MAX_PAGES` 个。
- 新组件 `TabPicker.tsx`：打开时查一次 `tabs.query({ windowId })`，再对出现的 origin 查 `permissions.contains`。不向标签页注入探针，
  不建监听；关闭即释放列表。`role="menu"` 加 `menuitemcheckbox`，↑↓ 移动，Enter 选择或勾选，Esc 关闭并把焦点还给输入框。
  按标题与域名做不区分大小写的筛选。组件很小，直接打进侧边栏，不做按需加载。
- 引用栏：当前页标签沿用现有的读取状态与授权浮层；其他标签页标签显示首字母、标题、"发送时加载"或兜底的"授权"，点标题切到那个标签页，
  点 × 移除。输入框为空时 Backspace 移除最后一个引用。
- 不监听被引用标签页的关闭与导航。发送时面板对每个引用调一次 `tabs.get`：已关闭的移除并提示一次；已导航的用新的网址和标题发送
  （引用跟随标签页）。打开浮层时同样刷新标题。
- `@` 检测只看光标前的文字，正则匹配 `(^|\s)[@＠](\S*)$`，在 `input` 与 `compositionend` 时执行，组字中不执行。邮箱这类
  `a@b` 不触发。
- 新文案进 `_locales` 的 en 与 zh_CN。

### 3.4 后台读取与问答

```mermaid
flowchart LR
  A[发送 多个页面] --> B[逐页核对窗口 标签页 网址]
  B --> C[休眠页先加载 最多15秒]
  C --> D[全部并行读取]
  D --> E[失败的页记入 skippedPages]
  E --> F[ask 按页轮流取段落]
  F --> G[引用跨页编号 带标签页与文档]
```

- [execute](../../apps/extension/src/runtime/execute.ts) 对每个页面沿用现有的 `matchesPage` 与 `read`，用 `Promise.all` 并行
  （最多 5 页），每个页面都登记 origin，撤销授权时停止运行的逻辑不变。
- [ask](../../packages/core/src/ask.ts) 已经支持多个快照。全部装得下时整页放进对话前部（利于前缀缓存），不改。装不下时现在是全局 BM25，
  一页很长或问题很泛（"对比这几页"）时可能只取到一页。改为**按页轮流**：每页各自按得分排序，依次取每页的第 1 段、第 2 段……直到预算用完。
  只有一页时结果与现在相同。
- 段落编号在全部页面间连续。来源按快照映射回各自的 `tabId`、`url`、`documentId`；点击跨标签页引用的行为已经有了，不改。

### 3.5 Agent

- [projection](../../packages/core/src/projection.ts) 现在只给模型一行"发送时所在的页面：标题，网址"，没有 `tabId`，模型要先
  `list_tabs` 才能读。改为对用户消息里的每个页面输出一行 `<page tabId=3 title="…" url="…" />`（标题与网址单行、限长、
  `JSON.stringify` 转义，做法同 read-frog 的 `pageTag`），模型可以直接 `read_tab`。系统提示加一句：这些是用户为这条消息引用的页面。

## 4. 安全与隐私

- 安装提示从无变为"读取和更改您在所有网站上的数据"。商店审核会因全站权限进入更严格的流程，商店的权限说明里写明用途：
  只在用户打开侧边栏或发起任务时读取页面，不常驻注入。
- 已安装的版本更新后会因为新增权限提示被浏览器停用，直到用户接受。目前只有商店未公开安装，影响限于测试用户；正式公开前完成这次改动。
- 网络请求的去向不变：只发往用户配置的模型服务商和用户正在处理的站点。读页本身不发网络请求。
- Agent 可以不经确认读取发消息窗口的任何 HTTP(S) 标签页并发给模型，列标签页时发出完整网址（§1）。
- [隐私说明](../privacy.md)按新行为改写。

## 5. 性能

- 首屏：引用栏只多几个标签，浮层是一个小组件，`pnpm size` 门槛不变。
- 输入：每次输入只对光标前的文字跑一次正则，`pnpm bench` 的输入到绘制门槛不变。
- 读页：每页仍是一次 `reader.js` 注入，P95 门槛按单页计。

## 6. 要同步修改的文档

| 文档 | 改什么 |
| --- | --- |
| [页面读取](../subsystems/page-reading.md) | 生产包声明全站主机权限；授权按钮只在用户收回访问后出现；多页读取 |
| [侧边栏](../subsystems/sidepanel-chat.md) | 引用栏、`@` 浮层、发送后保留、总结按钮的显示条件 |
| [后台对话与 Agent](../subsystems/agent-runtime.md) | 多页问答、`skippedPages`、Agent 消息里的 `<page>` 行 |
| [隐私说明](../privacy.md) | 权限表、授权说明、Agent 读取与列标签页 |
| [M0 计划](2026-12-16-m0-code-structure.md) | 变更记录：方案 A 的按站点申请被本计划取代 |
| [多服务商计划](2026-12-21-multi-provider-settings.md) | §3.5 注明服务商 origin 一般已在安装时授权，`permissions.request` 只在用户收回访问时出现 |

## 7. 路线图

两个阶段分别验收，共用分支 `sidepanel/tab-references` 和一个 PR。

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| 1 站点访问 | manifest、快照、`verify-dist`、E2E 改写、文档与隐私说明 | `pnpm check`、`pnpm test`、`pnpm build`、`pnpm test:e2e` 通过；§3.1 的收回访问实测在 Chrome 与 Edge 各完成一次 |
| 2 多标签页引用 | schema、协议、引用栏与浮层、多页读取、按页轮流、`skippedPages`、Agent 的 `<page>` 行 | 单测覆盖：上限、`@` 检测与组字、邮箱不触发、Backspace 删除、切换会话后迟到结果被丢弃、发送时标签页已关闭或已导航、部分页读取失败、旧记录可读、按页轮流（一页时与现在相同）、`<page>` 行的转义；E2E 引用两个夹具页并点击跨页引用；`pnpm eval` 加 3 个多页问答用例并出报告；`pnpm size`、`pnpm bench` 通过 |

### 自动验收记录（2026-12-21）

- 分支 `sidepanel/tab-references`，干净提交 `6dc5f91`，Windows、Node 24.12.0。`pnpm check`、`pnpm test`（293 项）、
  `pnpm build`、`pnpm test:e2e`（27 项）通过。新增 Chromium 场景验证双页问答点击第二页引用并高亮，以及 Agent 无需先列标签页就能读取引用。
- `pnpm size` 通过。与开工前 `16e4a1e`（代码同 `origin/main` 的 `e011c88`）相比，侧栏首屏 gzip 70.69 → 73.98 kB，后台 322.82 → 323.45 kB。
- `pnpm bench` 首次未通过：冷启动和长 Markdown 场景各一次长任务。等本机其他测量结束后，同一提交单独复测通过，故障自检捕获全部三项。
  基线 → 单独复测：冷启动 P95 34.6 → 36.1 ms，输入到绘制 P95 32 → 32 ms，侧栏门槛内长任务 0 → 0，
  中文长页读取 P95 6.5 → 7.2 ms，高亮注入 P95 3.4 → 3.1 ms。没有放宽门槛。
- `pnpm eval --replay` [报告](../../bench/eval/reports/2026-12-21-replay.md)：新增多页问答 3/3 通过，总计 14/15，意外请求 0；
  旧的 `zh-long-summary` 截断录制仍未通过。未使用真实模型，不评价回答质量。
- 未运行：Chrome 和 Edge 的真实站点授权收回与单站恢复、真实站点与自有 Key 的手动使用。计划保持 `in-progress`。

## 参考

- [交互原型](../design/prototypes/2026-12-21-tab-references.html)
- read-frog（本地 `references/read-frog`，2026-12-19 的 `47d84a38`）：`wxt.config.ts` 的 `host_permissions`；
  `entrypoints/sidepanel/host/page.ts` 的授权兜底；`utils/chat/page-context.ts` 的 `pageTag`；
  `entrypoints/background/chat/page-tools.ts` 的按需 `read_page`；`entrypoints/sidepanel/chat/composer-chips.tsx` 的"标签最多两行"。
  read-frog 是 GPL-3.0，sidesloth 是 Apache-2.0：**只借鉴做法，不复制代码**。

## 未决问题

1. **Agent 加载休眠标签页是否仍要确认。** 现在 `read_tab` 遇到休眠页会暂停，等用户点"加载"（`reason: "load"`）。加载会重新打开页面、
   向该站点发请求。建议保留这一确认；若去掉，Agent 直接 `tabs.reload` 并等待 `complete` 或 15 秒，需改 `agent-tools` 与 `agent-tabs`。owner 定。

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-21 | 在 `sidepanel/tab-references` 开始实施；未决问题不改变现有行为，Agent 加载休眠页仍需确认 | owner 指示开工 |
| 2026-12-21 | 初稿：owner 选定原型的方案一、选中时授权、发送后保留引用，以及安装时声明全站主机权限（方案 B）；Agent 读取未引用的标签页不确认，`list_tabs` 发完整网址 | owner |
| 2026-12-21 | 检视后简化：去掉 Agent 预读，改为 `<page>` 行带 `tabId`；去掉 `data-page.current`、关闭与导航监听、并发上限、浮层按需加载、Tab 键选择；按页保底改为按页轮流；`pageErrors` 改为保留 `pageError` 加 `skippedPages`；补 E2E 改写、文案、无障碍、许可证说明；三个阶段合为两个 | owner 指示按本计划开始实施 |
