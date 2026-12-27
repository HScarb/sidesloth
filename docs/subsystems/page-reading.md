# 页面读取

侧边栏跟踪本窗口的活动页，按需读出章节；后台为问答和 Agent 独立读取页面。两端共用同一套有上限、带章节路径与锚点的快照提取。
点击章节或引用时，面板可切到本窗口的来源标签页，在原文档中高亮并滚动到对应段落。

[网页翻译](page-translation.md)单独从实际可见的原文段落取文，不使用问答快照回填。译文只在扩展的 Shadow DOM 里；快照只读原文，`measure` 从元素数里扣除实际译文宿主，避免把临界页面误判为大页。用户主动添加的选段、截图仍以其选择为准。

## 事实来源

浏览器决定能看到的标签页字段和能否注入。[WXT 配置](../../apps/extension/wxt.config.ts) 只产生一份生产包
`chrome-mv3`，声明 `tabs`（owner 于 2026-12-17 选定方案 A），所以切页后能直接看到网址和标题。
安装时声明 `<all_urls>`：`captureVisibleTab` 不接受只写 HTTP 和 HTTPS 的全站权限。读页仍只处理 HTTP(S) 网址。用户限制站点访问后可单站申请，或点击工具栏图标得到 `activeTab`。面板使用
[createChromePageAccess](../../apps/extension/src/platform/page-access.ts)；后台通过 [createAgentTabs](../../apps/extension/src/platform/agent-tabs.ts)
把浏览器的标签页状态提供给 Agent 工具。看控件和操作页面见[操作网页](page-actions.md)。`tabId` 标识标签页，注入结果中的 `documentId` 标识当时的具体文档，重载同一网址也会改变。

## 运行路径

- 面板的 [createPage](../../apps/extension/src/chat/page.ts) 订阅 `onTargetChange` 后立即查询 `currentWindow` 的活动页。
  切页、页面导航、权限增减和[后台](../../apps/extension/entrypoints/background.ts)发来的同窗口图标消息都会触发重查。
- `access` 不弹窗。过滤非 HTTP(S) 页和扩展商店，注入一行 `func` 探针（返回 `true`）并看到 `documentId` 才算可读。
  这是轻量检查：标题和加载状态的更新都会重查授权，但不会注入 `reader.js`。
  `tabs` 只能让 URL 可见。工具栏授予的 `activeTab` 可以注入，即使 `permissions.contains` 查询主机权限返回 `false`。
- 不可读时显示“授权此站点”。`requestAccess` 在点击中直接调用 `permissions.request`，只请求当前 `origin` 加 `/*`，
  同意后再验证读取。浏览器没有给出网址时（极少见）不显示按钮，改为引导点工具栏图标临时授权。
- 后台的 [execute](../../apps/extension/src/runtime/execute.ts) 并行核对最多五页的窗口、标签页与网址，再读取页面；没带页面就不读。
  问答遇到休眠页通过 `loadTab` 加载，最多等 15 秒；读完再核对窗口和网址。按全局段落编号把来源关联到原标签页和文档。
  [Agent 工具](../../packages/core/src/agent-tools.ts) 的 `list_tabs` 只列发消息窗口的标签页。`list` 与 `inspect` 先排除非 HTTP(S) 页和扩展商店，
  再查 `permissions.contains`，没有主机授权的已加载页面才试 `activeTab` 探针。`discarded` 或 `status: unloaded` 不探测。
  一次运行内按标签页和网址缓存正文；`act` 动过或带着跳转的标签页会清掉缓存，并把新网址记进可读列表。
  Agent 在执行 `read_tab` 前重查该标签页及其网址（忽略 hash，保留查询参数），与列出时不同就不读；读取前后还会核对窗口和网址。
  需要用户处理时由面板的 `allowPage` 在点击中申请授权，或为仍未加载的标签页调用 `tabs.reload`，等到 `complete` 或 15 秒再继续。
- 面板的“读取此页”和后台读页都通过 `read` 注入 [reader](../../apps/extension/entrypoints/reader.ts)，结果经
  `executeScript` 带回，在调用端用 [readResultSchema](../../packages/perception/src/schema.ts) 校验，连同 `documentId` 组成快照。
  读取期间该标签页导航、结果里的 URL 与目标不同（忽略 hash），都作废为 `navigated`；注入失败时重做轻量检查，区分 `no-access` 与 `injection-failed`。
- 总结和问答在 YouTube 与 B 站的视频页先读字幕，见[视频总结框](video-summary.md)；没有字幕时才注入 `reader.js`。
- “提取正文”和补读则通过 `read` 的 `article` 选项按需注入 [article.js](../../apps/extension/entrypoints/article.ts)，直接提取网页而不取字幕。与 `reader.js` 分别受 16 kB gzip 门槛限制。文章克隆与大页纯文本降级都排除未展开的原生 `details`、`hidden`、`inert` 和 `aria-hidden=true` 区域。正文范围的密码框或折叠标记只作为节选线索，不能识别所有登录墙或 CSS 隐藏区域。
- [supplementDocument](../../apps/extension/src/runtime/markdown-model.ts) 在确认后独占原标签页，只向模型提供至多 20 个章节标题和 20 个候选标签。仅接受无重复、在范围内的编号，核对窗口、地址、原 `documentId` 和完整候选列表后设置原生 `details.open`。不点击网页按钮，不采信模型返回的正文。银行类站点、登录限制及不能验证的目标不自动操作。重新读取的快照没有变化就不创建新版本。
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

- 点击 [PageOutline](../../apps/extension/src/ui/PageOutline.tsx) 的章节或回答里的引用，`openCitation` 把来源交给 `PageAccess.highlight`。
  它核对窗口、标签页和网址，如果来源在本窗口的另一个已加载标签页，就先激活它。以 `documentIds: [快照的 documentId]`
  注入 [highlight.js](../../apps/extension/entrypoints/highlight.ts)，再由面板以 `tabs.connect` 连接同一 `documentId`，发送锚点。
  [脚本端](../../apps/extension/src/platform/highlight-handler.ts) 只接本扩展名为 `sidesloth-highlight` 的端口，用 `anchorSchema` 校验锚点。
  [highlight](../../packages/perception/src/highlight.ts) 用 `locate` 找到范围，以 CSS Custom Highlight（`sidesloth-cite`）显示，
  样式放在一个 adopted 的构造样式表里，不改页面 DOM。结果为 `shown`、`not-found`、`ambiguous`；窗口或文档已变、连接失败时返回 `gone`。
  无法定位时面板显示摘录，不在同网址的其他文档上猜测。

- 面板确认当前页可读后，`PageAccess.watchSelection` 注入 [selection.js](../../apps/extension/entrypoints/selection.ts) 并连接
  `sidesloth-selection` 端口。[脚本端](../../apps/extension/src/platform/selection-handler.ts)在选区停住 200 ms 后发送选中的文字，
  最多 6,001 个字符。[selectedText](../../packages/perception/src/selection.ts) 在焦点位于 `input`、`textarea` 时返回空。
  只监听顶层文档。标题或加载状态变化时保留已有连接；切换标签页、撤权或关闭面板时断开；网页跳转断开后，下一次变化时重连。

## 截图

用户点“截取网页”时，[startCapture](../../apps/extension/src/platform/capture.ts) 才把 [capture.js](../../apps/extension/entrypoints/capture.ts)
注入当前页顶层文档并连接 `sidesloth-capture` 端口，先发去界面文字。[脚本端](../../apps/extension/src/platform/capture-handler.ts)
在封闭的 Shadow DOM 里画遮罩，用 `popover` 放进顶层，只认 `isTrusted` 的事件，网页脚本不能替用户选。小于 8 像素的拖动不算。
选好后先移除遮罩，等两帧，再把区域和视口尺寸发给面板；面板前后两次核对同一页仍在最前面，调用 `captureVisibleTab`，
按占视口的比例裁剪，其余丢弃。取消、切换标签页、网页跳转、切换对话、关闭面板都会断开端口，脚本随即移除界面和全部监听。
用户把网站访问改成“点击时”后，单站授权不够截图用，会失败并提示点工具栏图标（得到 `activeTab`）再试；这一点尚未在真实浏览器里确认。

## 状态与生命周期

`current()` 在查询未完成或失败时返回 `null`。`checking` 后显示 `granted`、`needs-grant`、`denied` 或
`unsupported`。查询和授权分别校验运行号，切页或销毁时丢弃迟到结果，`onSettled` 返回的清理函数撤销监听。
面板读取状态为 `idle`、`reading`、`ready`、`no-access`、`failed`。切换标签页或 URL 变化只中止面板读页并回到 `idle`；
只有标题或加载状态变化时保留快照。后台读取不随面板关闭或切页而中止。后台没有常驻的 `tabs.*` 监听；只在读页期间监听导航。
读取前登记访问的 origin，撤销站点授权时，后台停止本次回答中读过该站点的运行。

`reader.js` 以 `globalName: false` 打包，结果只经返回值带回，页面隔离环境和主环境都不留全局变量。
`highlight.js`、`selection.js` 与 `capture.js` 在每份文档的隔离环境里各放一个处理函数（[port-listener](../../apps/extension/src/platform/port-listener.ts)）。接到连接即撤销 `onConnect` 监听，没人连接时 15 秒后也撤销。
面板不监听 `runtime.onConnect`。成功高亮后保持端口到下次点击、站点授权撤销、订阅撤销或面板关闭；
断线时脚本清除该端口的高亮，旧端口不清除新高亮；选区脚本断线时撤销 `selectionchange` 监听。

## 约束

展示当前页和章节不发网络请求。后台只在运行内缓存快照，Agent 在同一运行中按标签页和网址复用快照。会话保存页面信息、
引用与工具结果；Agent 列标签页时发给模型的未授权网址去掉查询参数与 hash，详见[隐私说明](../privacy.md)。
后台每次启动尝试将 `storage.local` 限制在 `TRUSTED_CONTEXTS`。
注入脚本不导入设置、存储和 UI；`packages/*` 不导入 `wxt`、`@webext-core/*`、`idb`、`solid-js`（Biome 守住）。
提取正文不发任何网络请求。`reader.js` 预算 16 kB gz（size-limit 卡住），
1 万字中文页的注入加解析加分块 P95 门槛 150ms（实测见[计划变更记录](../plans/2026-12-16-m0-code-structure.md#变更记录)）。

## 失败与兼容

`setAccessLevel` 缺失或拒绝时不阻断打开，注入脚本仍受导入限制。隐藏 URL 时无法识别受限页，
只提示点图标。注入失败不能据此宣称可读。尚未检测所有浏览器内置查看器。
探针、读页、高亮分别最多等待 15 秒，读页失败后的权限复查与首次注入共用时限。读页超时返回 `timeout`，取消返回 `cancelled`；
两者都立即移除临时监听，不采纳 Chrome 迟到的结果。已加载但未响应不属于“需要加载”，不会自动刷新。

## 验证

`pnpm --filter @sidesloth/extension test src/platform/page-access.test.ts src/platform/agent-tabs.test.ts src/platform/highlight-handler.test.ts`
覆盖授权范围、拒绝与迟到查询、主机授权与 `activeTab` 探针、跨窗口与导航作废、快照校验、超时取消、跨页激活和高亮端口的校验与清理。
`pnpm test` 还会运行感知层测试；
perception 的测试在 happy-dom 里读 [5 个夹具页](../../bench/fixtures/pages/README.md)，断言每块的锚点能在原页面上唯一找回、
标题路径、表单值不进快照（整页与 `text-fallback` 两条路径）、`snapshotId` 稳定且改一个字就变、超限页面走降级、
`maxChars` 截断、无正文为 `empty`、读取期间没有 `fetch` 或 XHR。
`node bench/extract-compare/run.ts [--runs 30] [--extension]` 在 Playwright Chromium 里对比提取器的要点覆盖、
噪声、体积、耗时与长任务（[cases](../../bench/extract-compare/cases.ts)），`--extension` 再经扩展测生产 `reader.js`。`pnpm build` 在 `apps/extension/.output/chrome-mv3` 生成生产包。
[verifyDist](../../scripts/verify-dist.ts) 核对[四类权限快照](../../apps/extension/manifest.permissions.json)，
拒绝 manifest 里的常驻脚本、快照以外的主机权限、公开资源和 `debugger`。它扫描打包后的脚本、页面、样式和 JSON，
拦截动态执行、远程脚本地址与网关地址。依赖里人工核对过的命中登记在 `knownHits`（文件、命中串、来源），
登记了却不再出现也算失败。登记内容包括面板与后台中 zod 的 `new Function` 探测（每个用到 zod 的入口先导入
[zod-jitless](../../apps/extension/src/platform/zod-jitless.ts) 关掉它），以及 `ai` 打包进来的 `@ai-sdk/gateway`
默认地址和一条文档链接。字符串扫描无法证明运行时请求的去向。
Chromium 程序触发动作与真实鼠标点击分开记录。普通标签页打开 `sidepanel.html` 会改变活动页，
仅适合检查界面。`runtime.getContexts` 中的 `SIDE_PANEL` 用来确认真实上下文。

首次运行 `pnpm exec playwright install --no-shell chromium`。先 `pnpm build`，再 `pnpm test:e2e`。用例默认加载生产包 `chrome-mv3`；
使用 [provider](../../apps/extension/e2e/provider.ts) 的用例加载单独构建的 `chrome-mv3-e2e`，权限与生产包一致。
[fixtures](../../apps/extension/e2e/fixtures.ts) 为每个测试新建临时配置，通过路由在本机返回测试页面，
拦截未知请求，记录请求列表并关闭上下文。调试开关只传给测试 Chromium，扩展没有 `debugger` 权限。
[panel.spec.ts](../../apps/extension/e2e/panel.spec.ts) 在独立窗口打开辅助标签页，检查输入和打点。
另用 `sidePanel.open` 测无需额外授权即可读页，用 CDP `Extensions.triggerAction` 触发扩展动作并观察真实侧栏，
验证换页、重复触发、双窗口和注入结果。[read.spec.ts](../../apps/extension/e2e/read.spec.ts) 读长中文夹具，
断言读取期间只有夹具站点的请求、隔离环境里没有含正文的全局值、主环境全局键不变；改标题保留快照，导航后快照作废。
[highlight.spec.ts](../../apps/extension/e2e/highlight.spec.ts) 断言点击章节后主环境的 `CSS.highlights` 里恰有一段、
内容是该章节、页面 `outerHTML` 不变、再点替换、重复注入仍是同一个处理对象；删掉的章节 `not-found`、重复的章节
`ambiguous`、重载后 `gone`；关闭面板后高亮消失。原生图标点击与授权弹窗仍按下列清单检查。

### 手动清单（尚未执行）

在 Chrome 116、当前版 Chrome 和当前版 Edge 上分别测试生产包 `chrome-mv3`，不用预授权的测试包。
每轮用全新的浏览器配置，只加载这一个包并固定图标。记录版本、系统、实际提示与偏差；无法测试的版本单独注明。

1. 打开两个不同站点的普通网页，记为甲、乙。回到甲，从浏览器侧栏菜单选择 sidesloth。
   若菜单没有入口则注明。预期甲、乙均可读，无“授权此站点”按钮。然后将站点访问改为“点击时”。
2. 关闭面板，在甲真实点击工具栏图标。预期打开面板并显示甲可读。再点两次，面板保持打开，
   不应切成不可读。在扩展管理页打开 SW 控制台，执行
   `await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})`，预期有一个面板。
3. 保持面板打开，切至乙。记录 `chrome.permissions.contains({origins:[locationOrigin + '/*']})`（`locationOrigin` 为乙的 origin）的结果。
   点开“当前页”应显示乙的网址和站点按钮。先拒绝请求，预期仍不可读，
   再允许，预期可读，另一个同站点标签页也可读，其他站点不受影响。撤销站点权限，预期恢复无权限。
4. 第二个窗口打开第三个站点，点击其工具栏图标。重复查询 `getContexts`，预期有两个面板。
   在第一个窗口切页、重载、点图标，第二个窗口标题和权限不变。关闭两个面板后预期面板数为零。
5. 记录首次点击时的打开体验和面板控制台 `performance.getEntriesByName("sidesloth:input-ready")[0]?.startTime`。
   该值从面板导航开始计时，不含点击至导航之间的时间。另记站点授权弹窗用语和扩展管理页的权限说明。
   加载已解压扩展不一定出现商店安装警告，不据此推断商店提示。
6. 关闭 SW 开发者工具，避免它让后台一直运行。使用支持工具的模型和不含私密信息的测试页，从甲发 Agent 消息请求对比甲乙。
   乙未授权时应暂停，历史中显示等待。点“允许访问”并在系统授权框中同意，确认无需重发，展开步骤能看到乙的正文。
   点乙的引用应切换到乙并高亮；关闭面板后高亮消失。把乙移到其他窗口，旧引用应只显示摘录。
   移回乙并撤销站点授权，从甲开新对话重复测试，点“跳过”应继续回答，不读乙的正文。
7. 在同一窗口预先授权一个长网页，让它在后台停留超过 5 分钟且未被丢弃。从前台标签页请 Agent 读取该长网页，
   核对步骤中的正文与原文，记录是否超时。已加载的页面不应出现“加载这个标签页”。
8. 用 `chrome://discards` 或 `edge://discards` 丢弃已授权的测试标签页，不切回它。从前台再次请 Agent 读取该页，
   等待时点“加载这个标签页”。记录加载是否抢走焦点、完成后是否自动继续，以及能否读到重载后的正文。
9. 在网页上选中文字，右键点“添加到 sidesloth”：面板关着时应打开并带上选段，开着时直接添加。
   再试内嵌框架、收回站点权限后的页面、PDF（记录菜单是否出现、有没有文字）和侧边栏自己的文字（应没有反应）。
10. 截图：真实鼠标拖选、整个画面、两边的 Enter 与 Esc，截完后光标是否回到输入框；高分屏、缩放 125%、多显示器、macOS；PDF 标签页；
    网站访问改成“点击时”之后；网页开着模态对话框时。从旧版本升级后确认扩展没有被停用、没有要求重新授权。核对标签页的真实图标。
