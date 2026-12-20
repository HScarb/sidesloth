# 侧边栏

工具栏图标打开 Solid 侧边栏：显示当前页与读取状态、章节、对话，底部可以“总结此页”或提问，回答流式显示并带可点击的引用。右上角切换到设置页配置模型服务商。

## 事实来源

[WXT 配置](../../apps/extension/wxt.config.ts) 声明 MV3 的权限和无弹窗的 `action`。
[入口](../../apps/extension/entrypoints/sidepanel/index.html) 生成 `sidepanel.html` 和 manifest 的 `side_panel`。
[msg](../../apps/extension/src/ui/i18n.ts) 按浏览器语言读取 en 或 zh_CN，键来自英文词典。

[品牌资源](../../apps/extension/public/brand/)使用 B + L2 树懒：`logo` 是带字标的横版，`mark` 是独立图形，
`-dark` 用于深色背景。WXT 从 [icon](../../apps/extension/public/icon/) 的 16、32、48、128 px PNG 生成 manifest 的 `icons`。
侧栏标题和[配色 01「雾灰与原棕」](../../apps/extension/src/ui/palette.css)跟随系统明暗模式，用户气泡在两种模式下都是灰棕底白字。

## 运行路径

[background](../../apps/extension/entrypoints/background.ts) 安装时关闭图标自动切换面板的行为。
`action.onClicked` 直接用被点击的 `tab.id` 调 `sidePanel.open`，在此之前没有异步等待，保留用户手势。
打开后发送带 `windowId` 的 `targetChanged`。首次打开时接收方可能还没挂载。
面板挂载时主动[查询本窗口的活动页与权限](page-reading.md)，无需依赖首次消息。

## 对话

UI 只和 [createChat](../../apps/extension/src/chat/chat.ts) 打交道（类型见 [chat/types](../../apps/extension/src/chat/types.ts)）：
`state` 是只读的 Solid store（目标页、授权、读页状态、消息、进行中的流、面板错误），方法有 `summarize`、`ask`、`read`、
`stop`、`openCitation`。

- 运行号：每次总结、提问、读取都开一个新运行并中止上一个（`AbortController` 传到读页与模型请求）；切换标签页或 URL、
  停止、站点授权被撤销也一样。旧运行迟到的读页结果、流式增量和结束事件一律丢弃，进行中的消息标为 `stopped`；回答一加入就算
  进行中，所以流开始前（等 `flows()` 动态导入时）结束运行，空回答同样标为 `stopped` 并落盘。
- 点击里的第一个 await 是 `page.requestAccess`（需要时），之后才读设置、读页。设置读不出是 `settings-unreadable`，
  没配置服务商是 `no-provider`，两者都不读页、不发请求。
- 快照按规范化 URL 缓存最近 3 份；回到之前的标签页直接用缓存的快照。
- 会话存 IndexedDB（[chat-store](../../apps/extension/src/platform/chat-store.ts)，库 `sidesloth` 版本 1，`conversations`
  与 `messages` 两个表）。一页一个会话，键是 `conversationKey`：去掉 hash、`utm_*`、`fbclid`、`gclid` 等追踪参数，
  其余参数排序。切到某页时 `open` 读出它的消息（读取校验失败的记录跳过），仍是 `streaming` 的改为 `stopped`，按
`createdAt` 排序、相同时问题排在回答与总结之前（chat 给的 `createdAt` 严格递增，同一毫秒的一问一答也不会相同）；
  读完前加进来的消息保留，提问会等历史读完再写。消息按 id 整条替换、后写为准，多个窗口不加锁；靠 hash 路由的单页应用
  会并成一个会话。流式中最多每秒落盘一次，结束、停止、出错时立刻落盘终态；面板关闭后旧运行的任何结果都不再写。
  会话超过 300 个时按 `updatedAt` 删最旧的及其消息。设置页可删除全部会话：经 chat 的 `clearAll` 结束当前运行、取消延迟保存、作废进行中的历史加载、清空界面，用同一个库清库后重新打开当前页的会话，再经 `BroadcastChannel("sidesloth-chats")` 通知其他窗口的面板只清空内存状态，已删除的问答不会写回，也不会作为历史发给模型。
- 流式文字经 [createFrameBuffer](../../apps/extension/src/chat/stream-text.ts) 合并，每帧最多写一次 store。
- `onAccessRevoked` 命中当前页 origin 时中止运行（包括分组总结的每一组），授权回到 `needs-grant`。
- `openCitation`：引用所在快照就是当前快照时按它的 `documentId` 高亮；否则按锚点在当前页尝试，找不到或文档已变返回
  `content-changed`；别的页面返回 `other-page`；多处匹配返回 `ambiguous`。回退时面板展示摘录。章节点击走同一路径。
- 固定流程 `@sidesloth/core`、Markdown 渲染与设置页都是动态 import，不在首屏。

[ChatView](../../apps/extension/src/ui/ChatView.tsx) 的消息列表只渲染最近 50 条，每条 `content-visibility: auto`，
“加载更早”再多显示 50 条。[markdown](../../apps/extension/src/ui/markdown.tsx) 用自写的
[markdown-parse](../../apps/extension/src/ui/markdown-parse.ts)（标题、段落、嵌套列表、引用、代码块、表格、行内代码、
粗体、斜体、链接）把回答变成 Solid 元素，按位置（`<For keyed={false}>`）更新，不用 `innerHTML`；图片不加载、只显示替代文字；
只有 http(s) 链接可点，带 `rel="noopener noreferrer"`；`cite:n` 只有本次回答登记过的编号才成为引用按钮。

## 设置

[SettingsView](../../apps/extension/src/ui/SettingsView.tsx) 懒加载，读写只经 [settings](../../apps/extension/src/platform/settings.ts)：
`chrome.storage.local` 的 `settings` 键，`{ version: 1, provider }`，用 zod 校验。没有存过是"未配置"，读失败或校验失败是
`unreadable`，界面提示且不当成未配置。保存时先在点击里调用 `permissions.request`（服务商 origin 加 `/*`），
同时保存设置，不等授权弹窗返回。接口地址换了 origin 而 key 栏仍是旧 key 时，旧 key 被清掉并提示重新填写。
key 栏从不回填已存的 key，留空表示不改；只在 origin 没变时沿用旧 key，换了 origin 留空就是没有 key，同样提示重新填写（不依赖保存时再读一次设置）。"测试连接"经 [guarded-fetch](../../apps/extension/src/platform/guarded-fetch.ts)
调 `checkProvider`；没授权时显示授权按钮。"清除 key"只清 key。页面写明 key 本机明文保存、便宜模型为空的成本、
Ollama 的 `OLLAMA_ORIGINS`。

guarded-fetch 是模型网关在扩展里唯一的 fetch：目的地 origin 必须等于已保存的 `baseURL` 的 origin，且
`permissions.contains` 确认已授权（查询失败当未授权），否则抛 `FetchBlockedError`、什么都不发；请求一律
`redirect: "error"`。

## 状态与生命周期

[main](../../apps/extension/entrypoints/sidepanel/main.tsx) 挂载
[App](../../apps/extension/src/ui/App.tsx)，输入框可用时记录 `sidesloth:input-ready`。
输入随面板销毁，不存储、不外发。后台不保活，不保存任务状态。

## 约束

使用 Solid 2，UI 框架只进面板。store 的写入要到下一个微任务才可读，[chat](../../apps/extension/src/chat/chat.ts) 不读回刚写入的值：当前目标页、读页状态和正在流式的消息另存为普通值，保存时用手里的消息。无常驻页面脚本、轮询、远程资源或模型请求。

## 失败与兼容

最低 Chrome / Edge 116。缺少 `tab.id` 时跳过打开。新面板尚未监听时，后台无需等待回复。

## 验证

`pnpm check` 生成 WXT 类型并检查代码。`pnpm test` 覆盖双语键和点击的同步调用，[chat-store.test.ts](../../apps/extension/src/platform/chat-store.test.ts) 用 fake-indexeddb 覆盖会话键、整条替换、
同一毫秒的问答重开时问题在前、重开时 streaming 改 stopped、校验失败跳过、LRU 淘汰、清空；[chat.test.ts](../../apps/extension/src/chat/chat.test.ts) 用内存 `PageAccess` 与假模型覆盖关闭面板后会话恢复、每帧一次的流式写入、A→B→A 的迟到增量与快照缓存、停止、分组总结两组并发时撤销、无服务商与设置读不出、点击里先弹授权、引用回退、追问带上历史，以及落进数据库的终态（一问一答都保存、结束早于最后一帧时尾段与引用随 done 保存、中途出错保存错误、停止立即保存为 stopped 且迟到的流不覆盖、忽略中止信号的模型在 A→B→A 中的迟到事件被丢弃、删除全部会话后迟到的流与延迟保存不写回；断言读原始记录），删除全部会话后下一问不带历史，共用一个库的另一个面板也清空，固定时钟且回答 id 排在前面时重开顺序与追问配对正确，`flows()` 加载中撤销授权时空回答在界面与原始记录里都是 stopped，[markdown.test.tsx](../../apps/extension/src/ui/markdown.test.tsx) 覆盖流式更新就地进行、只有登记过的引用是按钮、长回答分帧且关闭后取消剩余帧，[SettingsView.test.tsx](../../apps/extension/src/ui/SettingsView.test.tsx) 覆盖反复开关不留订阅、加载完成前关闭不再写入、换 origin 且保存时再读设置失败也不把旧 key 存给新 origin，[solid-build.test.ts](../../apps/extension/src/solid-build.test.ts) 确认测试跑在 Solid 的浏览器构建上（服务端构建里 `onSettled` 不执行、不响应），[markdown-parse.test.ts](../../apps/extension/src/ui/markdown-parse.test.ts) 覆盖渲染用的解析，以及设置的读写、换 origin 清 key、读失败为 unreadable、guarded-fetch 的放行与拦截。
[settings.spec.ts](../../apps/extension/e2e/settings.spec.ts) 保存后重开面板，key 不回到页面，未授权时测试连接不发出任何请求，换 origin 清 key。
[chat.spec.ts](../../apps/extension/e2e/chat.spec.ts) 在真实侧栏里：没配置服务商时总结给出提示且零外发；配置了但未授权时读页成功、回答以 `no-permission` 失败、对服务商零请求、key 不出现在页面和控制台。
[restore.spec.ts](../../apps/extension/e2e/restore.spec.ts) 预先写入一段会话，打开页面后恢复，留在 streaming 的回答显示为已停止，旧快照的引用展示摘录。
Playwright 不能应答浏览器的权限弹窗，已授权服务商的流式路径只在单测里覆盖。
`pnpm build` 后按[加载步骤](../../README.zh-CN.md#状态)安装，固定图标并点击，检查面板能输入。

`pnpm size` 使用[预算](../../.size-limit.json)和[首屏文件列表](../../.size-limit.mjs)，
从侧栏 HTML 收集脚本、预加载模块和递归静态依赖，去重后累计每个文件的 gzip 大小。
按十进制 KB 计算，size-limit 允许等于上限，因此首屏上限为 199999 字节，`highlight.js` 为 29999 字节。
`reader.js` 上限 16 kB（2026-12-17 实测 14.23 kB 加 10%）。其他懒加载块分别报数。
