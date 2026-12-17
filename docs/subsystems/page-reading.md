# 页面读取

侧边栏显示本窗口活动页的标题、网址和读取状态；用户点“读取此页”时，把页面正文读成一份有上限、带章节路径和锚点的快照，
列出章节，点击章节在原页面上高亮并滚动到那里。

## 事实来源

浏览器决定能看到的标签页字段和能否注入。[WXT 配置](../../apps/extension/wxt.config.ts) 只产生一份生产包
`chrome-mv3`，声明 `tabs`（owner 于 2026-12-17 选定方案 A），所以切页后能直接看到网址和标题。
站点访问权由 [createChromePageAccess](../../apps/extension/src/platform/page-access.ts) 按 origin 申请的可选主机权限，
或点击工具栏图标得到的 `activeTab` 提供。

## 运行路径

- [App](../../apps/extension/src/ui/App.tsx) 订阅 `onTargetChange` 后立即查询 `currentWindow` 的活动页。
  切页、页面导航、权限增减和[后台](../../apps/extension/entrypoints/background.ts)发来的同窗口图标消息都会触发重查。
- `access` 不弹窗。过滤非 HTTP(S) 页和扩展商店，注入一行 `func` 探针（返回 `true`）并看到 `documentId` 才算可读。
  这是轻量检查：标题和加载状态的更新都会重查授权，但不会注入 `reader.js`。
  `tabs` 只能让 URL 可见。工具栏授予的 `activeTab` 可以注入，即使 `permissions.contains` 查询主机权限返回 `false`。
- 不可读时显示“授权此站点”。`requestAccess` 在点击中直接调用 `permissions.request`，只请求当前 `origin` 加 `/*`，
  同意后再验证读取。浏览器没有给出网址时（极少见）不显示按钮，改为引导点工具栏图标临时授权。

- `read` 只在用户点“读取此页”时注入 [reader](../../apps/extension/entrypoints/reader.ts)，结果经
  `executeScript` 带回，在侧边栏用 [readResultSchema](../../packages/perception/src/schema.ts) 校验，连同
  `documentId` 组成快照。读取期间该标签页导航（`status: loading` 或 URL 变化）、结果里的 URL 与目标不同（忽略 hash），
  都作废为 `navigated`；注入失败时重做轻量检查，区分 `no-access` 与 `injection-failed`。
- [readPage](../../packages/perception/src/read.ts) 先用元素数和 `body.textContent` 长度限定范围
  （[scope](../../packages/perception/src/scope.ts)，1.5 万元素或 30 万字符）：页面不大时整页交给提取器（`full`）；
  超过时有 `main`、`[role=main]` 或 `article` 且这棵子树不超限，就只把它导入一份分离的文档再提取（`main-subtree`）；
  否则遍历文本节点、按最近的块级元素分段，每约 4ms 用 `scheduler.yield`（缺失时 `setTimeout`）让出
  （`text-fallback`，读不到样式，隐藏文字可能进来）。
- 提取器是 Mozilla Readability（[extract-readability](../../packages/perception/src/extract-readability.ts)），
  在 `document.cloneNode(true)` 的克隆上运行：它会改写给它的树，而克隆没有浏览上下文，不执行脚本、不加载资源。
  `serializer` 直接交回清理后的元素，不经 HTML 字符串。找不到文章（返回 `null`）时改走 `text-fallback`。
  提取器经 [readPageWith](../../packages/perception/src/read.ts) 注入，生产绑定在
  [index](../../packages/perception/src/index.ts)；对比用的 Defuddle 适配器只在 bench 里。
- [blocks](../../packages/perception/src/blocks.ts) 把标题、段落、列表、引用、代码、表格转成 Markdown 与纯文本；
  `input`、`textarea`、`select`、`option`、`button` 等表单控件和脚本、媒体一律不读。
  [chunk](../../packages/perception/src/chunk.ts) 按约 1200 字符打包，h1 到 h3 一定另起一块，超长段落按句末切开；
  每块记下标题路径。锚点两端各取约 80 字符，起点来自块的第一个元素，终点来自最后一个不短于 12 字符的元素，
  因为提取器可能删掉元素之间的页面文字（署名、表格）。超过 `maxChars`（默认 20 万）时丢掉后面的块并标 `truncated`。
- `snapshotId` 是 URL 与各块文本的 FNV-1a 64（[hash](../../packages/perception/src/hash.ts)），同页同内容稳定，
  改一个字就变。只剩标题回声（提取器在无正文时的回退）或没有块时返回 `empty`。
- [locate](../../packages/perception/src/anchor.ts) 在页面文本节点里找锚点：先忽略空白（提取后块与块之间的空白
  在页面上并不存在），找不到再忽略大小写；取每个终点之前最近的起点，唯一时返回 `Range`，多处为 `ambiguous`。

- [PageOutline](../../apps/extension/src/ui/PageOutline.tsx) 列出以标题开头的块。点击时
  （经 `createChat.openCitation`）`PageAccess.highlight` 以 `documentIds: [快照的 documentId]` 注入 [highlight.js](../../apps/extension/entrypoints/highlight.ts)，
  再用 `func` 调它放在隔离环境里的处理对象（键见 [highlight-handler](../../apps/extension/src/platform/highlight-handler.ts)），
  参数在页面一侧用 `anchorSchema` 校验。[highlight](../../packages/perception/src/highlight.ts) 用 `locate` 找到范围，
  以 CSS Custom Highlight（`sidesloth-cite`）显示，样式放在一个 adopted 的构造样式表里，不改页面 DOM；再点别处替换原高亮。
  结果 `shown`、`not-found`、`ambiguous`；文档已不在（重载、导航）时 `gone`，面板提示重新读取。

## 状态与生命周期

`current()` 在查询未完成或失败时返回 `null`。`checking` 后显示 `granted`、`needs-grant`、`denied` 或
`unsupported`。查询和授权分别校验运行号，切页或销毁时丢弃迟到结果，`onCleanup` 撤销监听。
读取状态 `idle`、`reading`、`ready`、`failed`。切到别的标签页或 URL 变化时中止进行中的读取并回到 `idle`；
只有标题或加载状态变化时保留快照。迟到的读取结果按读取运行号丢弃。
无常驻注入。`reader.js` 以 `globalName: false` 打包，结果只经返回值带回，页面隔离环境和主环境都不留全局变量。
`highlight.js` 每份文档只放一个处理对象，重复注入不叠加，不挂消息监听；显示高亮期间向扩展开一个端口，面板在
`onTargetChange` 订阅期内接住它，面板关闭或订阅撤销时端口断开，页面随即清除高亮。

## 约束

不保存 URL、标题或输入，不对外发送。后台每次启动尝试将 `storage.local` 限制在 `TRUSTED_CONTEXTS`。
注入脚本不导入设置、存储和 UI；`packages/*` 不导入 `wxt`、`@webext-core/*`、`idb`、`solid-js`（Biome 守住）。
生产包无默认主机权限。读页不发任何网络请求。`reader.js` 预算 16 kB gz（size-limit 卡住），
1 万字中文页的注入加解析加分块 P95 门槛 150ms（实测见[计划变更记录](../plans/2026-12-16-m0-code-structure.md#变更记录)）。快照只在侧边栏内存里。

## 失败与兼容

`setAccessLevel` 缺失或拒绝时不阻断打开，注入脚本仍受导入限制。隐藏 URL 时无法识别受限页，
只提示点图标。注入失败不能据此宣称可读。尚未检测所有浏览器内置查看器。

## 验证

`pnpm test` 覆盖授权范围、拒绝与迟到查询、轻量检查不注入 reader、读取的导航作废与结果校验；
perception 的测试在 happy-dom 里读 [5 个夹具页](../../bench/fixtures/pages/README.md)，断言每块的锚点能在原页面上唯一找回、
标题路径、表单值不进快照（整页与 `text-fallback` 两条路径）、`snapshotId` 稳定且改一个字就变、超限页面走降级、
`maxChars` 截断、无正文为 `empty`、读取期间没有 `fetch` 或 XHR。
`node bench/extract-compare/run.ts [--runs 30] [--extension]` 在 Playwright Chromium 里对比提取器的要点覆盖、
噪声、体积、耗时与长任务（[cases](../../bench/extract-compare/cases.ts)），`--extension` 再经扩展测生产 `reader.js`。`pnpm build` 在 `apps/extension/.output/chrome-mv3` 生成生产包。
[verifyDist](../../scripts/verify-dist.ts) 核对[四类权限快照](../../apps/extension/manifest.permissions.json)，
拒绝常驻脚本、必选主机权限、公开资源和 `debugger`。它扫描打包后的脚本、页面、样式和 JSON，
拦截动态执行、远程脚本地址与网关地址。依赖里人工核对过的命中登记在 `knownHits`（文件、命中串、来源），
登记了却不再出现也算失败。当前登记三项：zod 的 `new Function` 探测（每个用到 zod 的入口先导入
[zod-jitless](../../apps/extension/src/platform/zod-jitless.ts) 关掉它），以及 `ai` 打包进来的 `@ai-sdk/gateway`
默认地址和一条文档链接。字符串扫描无法证明运行时请求的去向。
Chromium 程序触发动作与真实鼠标点击分开记录。普通标签页打开 `sidepanel.html` 会改变活动页，
仅适合检查界面。`runtime.getContexts` 中的 `SIDE_PANEL` 用来确认真实上下文。

首次运行 `pnpm exec playwright install --no-shell chromium`。构建后运行 `pnpm test:e2e`。
[fixtures](../../apps/extension/e2e/fixtures.ts) 为每个测试新建临时配置，通过路由在本机返回测试页面，
拦截未知请求，记录请求列表并关闭上下文。调试开关只传给测试 Chromium，扩展没有 `debugger` 权限。
[panel.spec.ts](../../apps/extension/e2e/panel.spec.ts) 在独立窗口打开辅助标签页，检查输入和打点。
另用 `sidePanel.open` 测无授权状态，用 CDP `Extensions.triggerAction` 触发扩展动作并观察真实侧栏，
验证换页、重复触发、双窗口和注入结果。[read.spec.ts](../../apps/extension/e2e/read.spec.ts) 读长中文夹具，
断言读取期间只有夹具站点的请求、隔离环境里没有含正文的全局值、主环境全局键不变；改标题保留快照，导航后快照作废。
[highlight.spec.ts](../../apps/extension/e2e/highlight.spec.ts) 断言点击章节后主环境的 `CSS.highlights` 里恰有一段、
内容是该章节、页面 `outerHTML` 不变、再点替换、重复注入仍是同一个处理对象；删掉的章节 `not-found`、重复的章节
`ambiguous`、重载后 `gone`；关闭面板后高亮消失。原生图标点击与授权弹窗仍按下列清单检查。

### 手动清单（尚未执行）

用 Chrome 和 Edge 分别测试 `chrome-mv3`。每轮用全新的浏览器配置，只加载这一个包并固定图标。
记录版本、系统、实际提示与偏差。有条件时另测 116。

1. 打开两个不同站点的普通网页，记为甲、乙。回到甲，从浏览器侧栏菜单选择 sidesloth。
   若菜单没有入口则注明。预期不可读，显示网址与“授权此站点”按钮。
2. 关闭面板，在甲真实点击工具栏图标。预期打开面板并显示甲可读。再点两次，面板保持打开，
   不应切成不可读。在扩展管理页打开 SW 控制台，执行
   `await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})`，预期有一个面板。
3. 保持面板打开，切至乙。应显示乙的网址和站点按钮。先拒绝请求，预期仍不可读，
   再允许，预期可读，另一个同站点标签页也可读，其他站点不受影响。撤销站点权限，预期恢复无权限。
4. 第二个窗口打开第三个站点，点击其工具栏图标。重复查询 `getContexts`，预期有两个面板。
   在第一个窗口切页、重载、点图标，第二个窗口标题和权限不变。关闭两个面板后预期面板数为零。
5. 记录首次点击时的打开体验和面板控制台 `performance.getEntriesByName("sidesloth:input-ready")[0]?.startTime`。
   该值从面板导航开始计时，不含点击至导航之间的时间。另记站点授权弹窗用语和扩展管理页的权限说明。
   加载已解压扩展不一定出现商店安装警告，不据此推断商店提示。
