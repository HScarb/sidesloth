# 视频总结框

打开 YouTube 播放页或 B 站视频页时，右栏自动出现总结框：一块总结整个视频，一块按时间列出章节，点时间就跳转。
内容以字幕为依据，固定总结还可参考当前视频介绍区的文字。侧边栏的总结、问答和 Agent 读到同样的页面时也先用字幕。原因与取舍见
[计划](../plans/2026-12-22-video-captions.md)。

## X：按点击选择视频

- [注册](../../apps/extension/src/video/register.ts)：`x` 默认关闭。开启后只在 `https://x.com/*` 顶层动态注册 `x-video.js`。非目标路由不观察 DOM。帖子详情优先在右栏人物卡后插入，窄屏从视频角标打开底部卡片。生产版首页入口只链接原帖；测试构建另覆盖选中视频后继续滚动、换片确认和离屏回收。
- [页面控制器](../../apps/extension/src/video/x-watch.ts)以最近文章的唯一原帖链接和受支持的封面媒体编号识别视频，过滤回复或归属不明的引用。仅可信点击发起[选片](../../apps/extension/src/video/x-selection.ts)。不读资源记录，不把首页当成单视频，普通侧栏仍按网页处理；不提供视频交接或自动生成。
- [字幕适配器](../../packages/adapters/src/x.ts)在隔离世界读取已加载的 `subtitles` / `captions`，不改播放和 CC。总等待 5 秒，按时长、稳定边界、条数及字节限制筛查，拒绝部分或超限轨；长片头或片尾无对白可能被保守拒绝。
- [后台](../../apps/extension/src/video/x-serve.ts)只接受当前顶层 X 文档的一次性选择，按浏览器实时路由、站点开关、注入权与文档 ID 复验，不依赖 SPA 初始 URL。核对字幕后才查帖子、媒体、语言和字幕摘要值组成的缓存键。共享完成缓存与固定总结，不附帖子文字。停用、撤权、清空对话会中止运行；离开路由释放观察器和端口。

## 事实来源

- YouTube、B 站的哪个视频：标签页当前网址，由 [matchVideo](../../packages/adapters/src/match.ts) 判断。后台不信消息里的视频编号，只用它等浏览器的网址更新。
- 设置与结果都在 `chrome.storage.local`（[storage](../../apps/extension/src/video/storage.ts)）：`video-settings` 四个开关，
  后台与设置页都写；`video-summaries` 最多 100 个写完的总结，只有后台写，最久未看的先删。键是站点、视频和分 P，不分模型。每次写完分配新的 `revision`，命中缓存沿用原版本。
- [视频收件箱](../../apps/extension/src/video/handoff.ts)在 `chrome.storage.session`，每窗口一个 `panel:video:<windowId>`。只存点击时间、来源标签页和文档、视频键、缓存版本、可选的章节序号，不存正文。
- 模型是侧边栏当前选中的模型，请求经同一个受限的 fetch（[guardedLlm](../../apps/extension/src/runtime/execute.ts)）。

## 运行路径

- **注册**：[syncVideoScripts](../../apps/extension/src/video/register.ts) 按开关用 `scripting.registerContentScripts` 注册
  [video-box](../../apps/extension/entrypoints/video-box.ts)，匹配 YouTube 整站和 B 站 `/video/`。安装、更新、浏览器启动和开关变化时都同步。
- **跟随页面**：[watchVideos](../../apps/extension/src/video/watch.ts) 监听 `navigation` 的 `currententrychange`。不是视频页时没有 DOM、端口和轮询。
  视频变了就断开上一个端口、移除框，再等标签页可见、右栏出现（最多 15 秒），然后请求。
- **框**：[createBox](../../apps/extension/src/video/box.ts) 是 Shadow DOM 里一组固定元素；[render](../../apps/extension/src/video/render.ts) 复用侧边栏的
  Markdown 解析器，只生成文字和几种固定元素，流式时只替换变了的块。
- **高度**：[followColumn](../../apps/extension/src/video/site.ts) 在并排时用画面底边减去框顶（B 站从 UP 主块下方开始，不含弹幕发送条）。整框上限通常为 280–680 px；视口扣除框顶距文档起点的距离和底部 16 px 后空间不足时，最低可缩到 220 px。移到视频下方、全屏或画面不可测时取 420 px 和 55vh 中的较小值。
  播放器、右栏宽度、UP 主块或窗口变化合并到下一帧测量，不跟随滚动和播放进度。隐藏本站或离开视频时撤销监听和待测帧，撤销隐藏后重新跟随。
  [卡片](../../apps/extension/src/video/box.css)从第一段文字开始占满上限，写完按较长标签的内容收缩；只有正文滚动，切标签保留各自位置，折叠只留标题。
- **文案**：建框前先向后台要一次所选界面语言的文案，拿不到就用浏览器的语言。
- **请求**：一个端口一次请求（[协议](../../apps/extension/src/video/protocol.ts)）。[serveVideo](../../apps/extension/src/video/serve.ts) 核对发送者和网址，
  先查缓存（记有语言，与当前[回答语言](settings-page.md#偏好设置)不同就重新生成；没有语言记录的旧结果照用），再读字幕、调用 [summarize](fixed-flows.md)，把引用编号换成 `[2:15](time:135)` 发回。[splitVideo](../../packages/core/src/video.ts) 以第一个带时间的标题分成两块。
- **字幕**：[readCaptions](../../packages/adapters/src/read.ts) 打包成 `captions.js`，由后台注入页面主世界，读完即结束，最多 14 秒。
  - [YouTube](../../packages/adapters/src/youtube.ts)：依次用播放器内存里的凭证、播放器自己的字幕请求、开关一次字幕（之后恢复开关和偏好）。放广告时立即返回 `ad`，框等广告结束再试。
  - [B 站](../../packages/adapters/src/bilibili.ts)：重发播放器已签名的 `x/player/wbi/v2` 请求，找不到就失败，不发未签名的。
- **介绍区**：仅在字幕成功且确定要生成固定总结后，[readVideoIntro](../../apps/extension/src/platform/video-intro.ts) 向同一文档按需注入 `video-intro.js`。
  [videoIntro](../../packages/adapters/src/intro.ts) 核对网址、播放器、标题与分 P，用限定区域的文本，不展开简介，不读取评论、推荐或操作状态；归属不明就只用字幕。换片或失去文档访问时终止。
  背景不单独写入缓存或会话，不随交接、问答或 Agent 工具发送。
- **带入追问**：「继续提问」选择总结标签的内容，不含章节；「问这章」选择该章标题、正文和开始秒数。点时间仍只跳转。框与后台用同一个 [splitChapters](../../packages/core/src/video.ts) 按展示顺序编号（从 0 开始），遇到下一个标题即结束，即使该标题没有时间。只有带时间的章可单独提问。
  `panel` 请求到达后，后台在任何等待前打开侧栏，按发送者绑定来源并投递引用。侧栏收件时检查 60 秒时限；[resolveVideoHandoff](../../apps/extension/src/video/handoff.ts) 在收件和发送时核对窗口、标签页、顶层文档、当前注入权限、视频和分 P，只从同版本缓存取内容。带入不重新生成，也不自动发送。
- **侧边栏**：[read](../../apps/extension/src/platform/page-access.ts) 遇到视频页先读字幕，没有字幕或读取失败退回网页正文；放广告时返回 `ad`。
  来源带 `time`，引用显示为时间，`seek` 核对标签页仍是那个视频后切过去并设置播放位置。

## 状态与生命周期

框的状态：读取中、等广告、分组进度、写作中、完成（含停止）、一行说明。换视频、离开或停止都会断开端口，后台随即中止请求；切标签页不中止。
运行期间后台每 20 秒保活一次。只有正常写完的结果进缓存。扩展更新后旧页面里的脚本失去后台，点按钮会提示刷新页面。

## 约束

- **B 站在 `#app` 去掉 `data-server-rendered` 之后才能插入。** 更早插入会打断页面接管服务端内容，合集列表从此点不动。
- 资源记录默认只留 250 条，满了就找不到播放器的请求。框的脚本先调到 1,000，满时再加。
- 网页的样式优先于 `:host`，YouTube 又把所有 `div` 的外边距清零，所以框的外边距要写 `!important`。
- 会请求模型、改设置的按钮只接受 `event.isTrusted` 的点击；框内按键不传给网页。
- 自动模式下，关掉了自动总结、私享视频、超过 2 小时的视频都要点击才请求模型。
- 凭证和签名地址只发回原网站，不存、不记日志、不进夹具。字幕当作不可信数据过 [schema](../../packages/adapters/src/schema.ts)，放在 `<page>` 围栏里。
- B 站切换视频后页面标题更新较晚。视频框不直接使用标签页标题，介绍区标题需与当前视频数据吻合；侧栏读页仍保留原有的标签页标题回退。
- `video-box.js` 与 `x-video.js` 各自上限 15 kB gz，`captions.js` 和 `video-intro.js` 各自上限 5 kB gz。

## 失败与兼容

两站的接口都没有公开契约。模型出错时，框在提示下面用小字显示服务商返回的错误（已脱敏）；超长与被过滤显示结束原因和输出 token 数。失效时框显示“没能读取这个视频的字幕”和重试，侧边栏退回网页正文；右栏的选择器失效时框不出现。
旧对话的来源没有 `time`，仍然有效。设置损坏时关掉自动总结，不当作默认值。
旧 `panel` 请求、没有版本的旧缓存和中途停止的结果仍可打开侧栏，不提供章节交接。来源变化、权限撤回、版本被替换或删除、章节不存在或所选正文超过 12,000 字符时交接失效，不改用整份总结或当前页。

## 验证

[X 端到端测试](../../apps/extension/e2e/x-video.spec.ts)使用本地原生字幕和模拟模型，分别检查生产与测试构建。

[adapters 单测](../../packages/adapters/src)覆盖凭证顺序、恢复字幕、广告、预览播放器、分 P、错视频和时限；
[video 单测](../../apps/extension/src/video)覆盖后台流程、缓存、注册和插入时机。[video.spec.ts](../../apps/extension/e2e/video.spec.ts)
在本地 YouTube 替身页上跑整条流程，另用 B 站替身页检查 UP 主块变化与画面底边。`pnpm bench` 检查框出现时没有长任务。

改动选择器、取字幕或插入时机后，在真实的两站各看一遍：字幕能取到、换视频后更新、B 站合集列表仍可点击、窄窗口下框仍可见。
