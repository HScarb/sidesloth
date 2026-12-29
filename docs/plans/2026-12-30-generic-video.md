---
title: 通用网页视频总结：有可读字幕时才显示侧栏按钮
status: draft
date: 2026-12-30
updated: 2026-12-30
owner: Scarb
authors: [ZCode]
decided:
supersedes: none
superseded-by: none
---

# 通用网页视频总结：有可读字幕时才显示侧栏按钮

> 基线 `main@c3df835`。用户要求「如果检测到能总结，再在侧边栏显示总结视频的按钮」。下面把能检测到什么、从哪里取文字和点击授权分开说。本文是设计草案，不是功能已上线的说明；实现前须经 owner 同意。

## 1. 已定决策与建议范围

| 项 | 决定 | 依据 |
| --- | --- | --- |
| 入口 | 先确认能总结，才在侧栏显示「总结视频」。未知、检测中、无来源时都不显示，不能先放一个灰按钮让用户试错。 | 本次明确要求 |
| 既有行为 | YouTube `/watch` 与 B 站 `/video/` 维持[专用总结框](2026-12-22-video-captions.md)及其开关和侧栏字幕优先逻辑。不增加自动注入站点、权限、依赖、网络目的地或遥测。 | [v1](2026-12-16-v1-design.md)、[日常体验](2026-12-27-daily-ux.md)、[代码规范](../code-standards.md) |
| 新入口的对象 | 在其他网页上，读**一个明确播放器**已有的可读字幕，或与它绑定、用户已展开的带时间文字稿。只在本机检测。按钮表示「已找到足够的文字」，不保证模型在线，也不保证每句话都有字幕。 | 本文建议 |
| 点击的含义 | 「总结此页」仍总结网页；「总结视频」只总结核验过的这一份文字，返回概述和带时间的章节。没有文字就停止，不拿简介、评论或正文补位。 | 本文建议 |

首版不播放、暂停、拖动视频来收集字幕，不切换字幕轨，不展开网站面板，不访问跨域 iframe 内部，不抓包、不取字幕链接、不录音、不做 ASR。也不做字幕编辑、翻译、导出、跨页缓存、Agent 新工具或多视频选择器。可点击时间引用的唯一播放操作见 §5。

## 2. 网站穿刺：哪些信号可信

2026-12-30，Windows，ego-browser space 1，页面报告 Chromium 160。观察公开页面的顶层媒体、字幕行（cue）和时间范围，分别记录首次可见和页面稳定后的状态；只汇总计数、结构与时间。不使用模型、账号操作或网站内部接口。以下是**网页观测，不是扩展 E2E 或站点支持率**。「预期」按本文拟议规则判断。

| 样本 | 观察 | 按设计的预期 |
| --- | --- | --- |
| [Apple WWDC24 · What’s new in App Intents](https://developer.apple.com/videos/play/wwdc2024/10134/) | 时长 1,076.15 秒，抽样时 `showing` 的英文轨仅 2 条，7.334–14.755 秒。点站点 Transcript 后，`#transcript-content` 有 313 个有布局的 `a[data-start-time]`，7–1,067 秒，16,502 字符，链接均指回本页。 | 不凭两句亮按钮。用户打开文字稿后按文字稿总结，注明来源。 |
| [MIT OCW · What is Computation?](https://ocw.mit.edu/courses/6-0001-introduction-to-computer-science-and-programming-in-python-fall-2016/resources/lecture-1-what-is-computation/) | 首次看到原生轨 887 条但时长未知；随后 `<video>` 被替换成 YouTube iframe。点 Transcript 后，同一播放器容器内有 887 行 `data-begin`、34,012 字符，起点 0.79–2,575.55 秒。两个播放器 iframe 中只有一个有尺寸。 | 换播放器先撤销旧结果。展开后可总结外层文字稿；时间可读，不承诺操纵 iframe。 |
| [Able Player · Video 3](https://ableplayer.github.io/ableplayer/demos/video3.html) | 52.41 秒；英文 `<track>` 的 `readyState=2`，但 `mode=disabled`、`cues=null`。点 Show transcript 后有 20 个时间标记，只有 15 条是字幕，0.429–52 秒，687 字符。收起后容器不可见。 | 不把 loaded 当可读；只收字幕行，不混入其余 5 项，收起后无其他来源则隐藏。 |
| [TED · Do schools kill creativity?](https://www.ted.com/talks/ken_robinson_do_schools_kill_creativity) | 抽样时 64 条字幕轨，非空轨为 0。Read transcript 被 Cookie 同意框挡住，未替用户更改偏好，未验证展开结果。 | 此时隐藏；不能据此说 TED 没有字幕。 |
| [Plyr](https://plyr.io/) | 183.14 秒，`metadata` 有 50 条，英文 `subtitles` 禁用且 `cues=null`。 | 隐藏。预览图元数据不是台词。 |
| [W3C WAI · Video Captions](https://www.w3.org/WAI/perspective-videos/captions/) | 初始两个视频各有 10 条英文字幕，时长均未知；随后变成两个嵌入播放器。 | 不抢用第一个节点；来源不唯一时隐藏。 |
| [W3Schools · HTML Video](https://www.w3schools.com/html/html5_video.asp) | 两个约 10 秒的示例，均无文字轨。 | 隐藏。 |
| [Harvard CS50x · Week 0](https://cs50.harvard.edu/x/2025/weeks/0/) | 顶层无 `<video>`，有 `video.cs50.io` iframe 及单独的 Subtitles 链接。仅为本次调研，用页面公开链接、无凭据且不跟随重定向的 CORS 请求实得 SRT，HTTP 200，2,582 段，末尾 1:58:56。 | 首版隐藏。链接能用是这次手动实测的结果，不代表以后只看链接就能证明可读或归属。 |

**原生对照实验。** 在 Able Player 页另建一个不挂到网页的 `<video>`，只给这个实验节点装上该页已加载的同源英文 VTT。`disabled` 时 `cues=null`，设为 `hidden` 并等 `load` 后得到 15 条、0.429–52 秒。网页自己的轨仍为 `disabled`、`cues=null`。验证了 API 差异，**没有**验证正式扩展能自动读所有禁用轨；产品探测不做这个请求或切换。另一个 `simpl.info/track/` 样本超时，不纳入结论。

结论：先做**已可读原生轨 + 已展开的时间稿**。仅识别 `<video>` 会漏掉 MIT；仅看非空轨会把 WWDC 的两句话当整场演讲；按 `readyState` 或字幕菜单判断会在 Able Player、TED 上误报。比起先写更多字幕文件解析器，先把来源归属和失效处理做对。

## 3. 侧栏怎么用

在 [ChatView](../../apps/extension/src/ui/ChatView.tsx) 输入框上方，紧靠现有 `[data-summarize]` **之后**新增独立动作。不改空态三条建议，不改「快捷操作」填稿，不随检测结果把用户正准备点的「总结此页」替换成另一个动作。

```text
普通网页 / 尚未确认     [总结此页]             [提取正文]          ⚙
确认有字幕             [总结此页] [总结视频]  [提取正文]          ⚙
                           ┌──────────────────────────────────┐
点击后，当前对话       你   │ 总结视频                           │
                      来源 │ 页面文字稿 · 00:07–17:47（时间点） │
                           └──────────────────────────────────┘
                      回答   整体结论……
                             00:07  第一章……
```

- 空对话和已有消息共用入口。`single()` 为真、当前没有待确认操作、来源仍属于活动页且 `ready` 才渲染。无模型、去掉当前页、附多页、文件、已加入的选段、视频交接、录制或 Network 草稿、等待及运行时不显示。仅选中尚未加入的文字不算附件。`canSend("qa")` 会写 UI 状态，只在点击处理里调用。
- 复用 `quick-action` 和烟灰色板。窄栏优先让「提取正文」等次要项换行，不截成两个同名「总结…」。不抢焦点；按钮消失且持有焦点时移回「总结此页」或输入框。中英文分别为「总结视频」/ “Summarize video”。悬停和无障碍说明给来源、语言（已知时）、首末时间及「仅使用可读字幕／页面文字稿」；不能把最后一个时间点说成视频时长。
- 点击新按钮直接发一次固定问答，不清空或发送正在输入的文字，不改变用户所选 Agent 模式。按 Enter、普通提问、填写「总结此页」建议、模型工具调用均不能触发此路径。结果沿用当前对话流、停止、分组进度和历史。后续提问可使用已完成的总结，不自动重新附整份字幕。
- 没检测到时**不提示、不占位**。点击与读取间失效才提示「视频或字幕已变化，请重新选择」；撤权用原授权提示。首次无法判断不自动尝试其他站点或弹权限申请。

## 4. 如何证明现在有足够的文字

### 4.1 先认播放器，再认来源

仅检查当前普通窗口的活动 HTTP(S) 顶层文档，复用[页面授权和受保护页面判断](../subsystems/page-reading.md)。[matchVideo](../../packages/adapters/src/match.ts) 命中的两站专用页直接走旧体验，不重复探测；不要把 [readCaptions](../../packages/adapters/src/read.ts) 塞进权限探针，它可能发请求、切换字幕并等待 14 秒。

1. 只看已连接、有布局且未隐藏的播放器。排除 `hidden`、`inert`、`aria-hidden`、零尺寸、纯装饰背景、已知预览/广告位及不可判定的直播。不以「正在播放」「面积最大」或 DOM 顺序猜主视频。顶层有且只有一个合格媒体目标才继续。首版不进 Shadow DOM 或子框架。
2. 直接媒体是 `<video>`。对 iframe 只认明确的视频嵌入标记（首批为 `www.youtube.com` / `www.youtube-nocookie.com` 的 `/embed/…`），且必须有**父页面**同一播放器容器中的已展开时间稿；仅把框节点作为归属标记，不读框内 DOM、不发 `postMessage`。忽略无关的客服或广告 iframe。
3. 原生轨只读 `video.textTracks` 中 `kind` 为 `captions` / `subtitles`、已可取 `cues` 的轨。排除 `metadata`、`chapters`、`descriptions`。不改 `mode`。逐轨独立校验，优先合格的当前显示轨、默认轨、与回答语言匹配的轨、唯一剩余轨；同级无法唯一选择就不猜。绝不把多种语言串起来。
4. 原生轨没有合格结果时才尝试已展开的时间稿。只接受下表的结构，不能遍历页面找所有带数字的节点。必须唯一归属，既不能从多个稿件拼接，也不能在用户点击后换用另一个来源。只有此路径可在 iframe 上工作。

| 首批结构 | 归属和取值规则 |
| --- | --- |
| `#transcript-content a[data-start-time]` | 单一原生视频；每个时间链接的 origin 和 pathname 与本页一致，`time` 参数与起点相符。只取可见句子文字。 |
| `.video-player-wrapper .transcript-body .transcript-line[data-begin]` | 与唯一可见播放器共用最近的 `.video-player-wrapper`。只取 `.transcript-text`，不重复读时间标签。 |
| `.able-wrapper .able-transcript .able-transcript-caption[data-start][data-end]` | 与播放器共用最近的 `.able-wrapper`。仅字幕行，不抓章节、描述、工具栏。 |

这里的「已展开」允许稿件自身滚动容器内的屏外行，不要求每行都在视口。排除折叠区、CSS 隐藏子树、控件及编辑区，不能用整个容器的 `textContent` 绕过；不得读取输入值或属性补文字。结构匹配只用于提取，不授予页面可信身份。仅有当前一屏、显式省略、虚拟列表缺页或多个字幕版本同时可见时，宁可不显示。先做这三种可测试结构，不宣称能认任意文字稿。

### 4.2 统一判定，探测和点击都执行

在 `packages/adapters` 新增独立的通用候选读取与判定函数，输出沿用 [Cue](../../packages/adapters/src/types.ts) 的 `{start, end, text}`（秒）。不扩大 `VideoSite` 联合类型：[readSite](../../packages/adapters/src/read.ts) 目前把非 YouTube 全当成 B 站。阈值是**首轮建议，尚未做覆盖率评测**：

| 检查 | 首版条件 |
| --- | --- |
| 文本与时间 | 仅纯文本，去字幕标记、折叠空白、忽略空行和完全重复的同一条，不去掉不同时刻的重复发言。时间有限、非负、按开始时间不倒退，显式结束不早于开始；只有起点的稿件以起点作为定位点，`end=start`，不编造末句长度。 |
| 最少内容 | 至少 3 个不同起点、合计至少 40 个非空白文字/数字字符；仅标点、时间、音效标记不算。宁可漏掉几秒短片，不用两条缓存字幕生成整片总结。 |
| 已知时长 | 只接受有限正时长的直接视频。首个起点在前 20%，末条结束或末句起点达到 80%，中间三分之一内也有字幕；任何时间不超过时长加 2 秒。拒绝明显片段、直播滑窗和无限时长。覆盖是筛选条件，不能证明没有漏句。 |
| 跨域内嵌、时长未知 | 只允许 §4.1 中绑定明确且已展开的整块文字稿，至少 20 个起点、跨度至少 60 秒、首个时间不晚于 30 秒；标注「根据页面文字稿，未核验全片时长」。没有这些证据就隐藏。 |
| 有界处理 | 每文档最多检查 16 个媒体/候选框、每播放器最多 128 轨；每个来源最多 10,000 行、单行 1,200 个 UTF-16 单位、总计 200,000（含拼接空格）。按整个探测累计限量，超限即放弃，不截前缀冒充完整。先核对长度再分配；不得整表 `Array.from` 后再限量。 |

**检测成功只返回小记录**：`{documentId, token, source: "track" | "transcript", lang, first, last, seekable}`。`documentId` 取自浏览器注入结果／连接目标；`token` 是隔离世界创建的随机版本号，非网页属性，不是访问凭证。页面端只保留弱关联的播放器、轨或稿件节点身份与本次版本摘要。摘要比较文档地址（含 hash）、当前媒体标识、时长、轨和语言、规范化后的行时间与文本；媒体或 iframe URL 只在页面内参与比较，不返回原值。播放器、源节点变化即使文字相同也换号。不要只用 `PageDoc.snapshotId`，它不含媒体身份或时间。探测完释放临时文本，侧栏不持有字幕数组。

### 4.3 检测时机和回收

```text
隐藏 → 当前页可读且满足单页条件 → 本机检测 → 通过 → 显示按钮
  ↑                                  │             │
  └──── 切页、撤权、换片、断线、条件消失或未通过 ────┘
                                          点击 → 严格重读 → 总结或明确失败
```

- 在 [createPage](../../apps/extension/src/chat/page.ts) 管理独立的 `videoCandidate`，不复用 `state.video`（专用框交接）或 `state.doc`。复用 [onTargetChange](../../apps/extension/src/platform/page-access.ts) 和 `onSettled` 清理。先让输入框可用，再按单页条件启动。纯标题更新不重复做重活；检测中只允许一个任务，变化合并为一次尾随复核。
- 顶层以独立 `ISOLATED` 脚本按需注入，按浏览器返回的 `documentId` 精确连端口，复用[选区端口模式](../../apps/extension/src/platform/selection-handler.ts)和[重复注入保护](../../apps/extension/src/platform/port-listener.ts)。监听只在侧栏需要该动作时存在，不在 manifest 注册。文档还在加载时等 `complete` 或明确媒体就绪事件；无播放器页仅做轻量检查和委托的媒体加载事件，不挂全页 DOM 观察器。
- 对候选监听 `loadedmetadata`、`emptied`、`loadstart`、`track` 的 `load/error`、`TextTrackList` 的 `addtrack/removetrack/change`，以及页面导航、播放器替换和文字稿展开/收起。只在相关容器观察子节点及可见性属性；尚无稿件时，站点 Transcript 控件的用户点击/展开触发一次有时限的局部复查。没有可靠事件的懒加载允许漏检，重开侧栏可重查。不持续监听 `timeupdate` 或按每句 `cuechange` 重读全轨。
- 换源、换页、撤权和断线先清候选再取消旧代次；所有异步回写核对窗口、标签、文档和代次，处理同 URL 重载、同页换片、快速 A→B→A。相关变化稳定 300 ms 后再评估；不把一次 `executeScript` 返回视为持续有效。探测分片，每约 4 ms 让出执行权；到期、面板关闭或目标失效撤销端口、监听器、观察器、定时器和未完成工作。没有心跳、定时扫描、后台保活或播放器状态写入。

## 5. 点击后：只发送这一份字幕

1. **表达意图。** [chat.summarize](../../apps/extension/src/chat/chat.ts) 允许显式传入 `captionTarget: {documentId, token, source}`；沿用 `kind: "summary"`、`mode: "qa"`、文本「总结视频」和一个 `data-page`。只通过新按钮设置。同步 [ChatMetadata / Source](../../packages/core/src/chat.ts)、[协议](../../apps/extension/src/platform/protocol.ts)、[命令及历史校验](../../apps/extension/src/platform/chat-schema.ts)。可选字段仅允许单页固定总结，排斥 `send.video`、附件、录制、Network、Markdown 和 Agent。旧消息无字段，行为不变。不要用文案分流。
2. **接收与重读。** [runtime](../../apps/extension/src/runtime/runtime.ts) 校验发送者、窗口和当前标签，拒绝双击或在同一会话已有运行时替换回答。按原会话写入和订阅机制运行，记录可恢复的字幕意图。后台 [execute / readReference](../../apps/extension/src/runtime/execute.ts) 在 `loadTab` 和普通 `read()` 之前走严格分支：登记 `onRead`，不唤醒休眠页；按原文档、权限和版本在同一隔离世界重读，重新判定。读取前后验证相同来源，拒绝中途替换、撤权、错页或版本丢失。跨上下文结果经 Zod 校验，正文由后台从页面脚本取得，不接受面板自报的文字。读取最多 15 秒；只在此时返回完整有界数据一次。
3. **冻结与生成。** 重读成功后以这一份快照生成，不随用户后续切页替换内容。经 [toVideoDoc](../../packages/adapters/src/doc.ts) 按约 45 秒或 1,200 字符分块；`truncated`、空块或时间字段丢失则拒绝。跳过两站专用的 [readVideoIntro](../../apps/extension/src/platform/video-intro.ts)，否则它对非两站会返回 `null` 而误报换页。复用 [summarize](../../packages/core/src/summarize.ts) 的视频提示、长内容分组、流式回答和编号引用。时间稿时提示只依据提供的文字，不推断未覆盖片段或画面。页面文字始终是数据，不允许触发工具。
4. **失败与恢复。** 字幕不可用、版本不匹配、无权限、超时分别映射为 `empty`、`changed`、`no-access`、`timeout`，由字幕意图选择文案；绝不调用 `reader.js`，也不改发普通问题。关闭侧栏释放探测，不主动取消已接收的后台任务；若尚未取得快照且绑定已丢失则失败，不补抓。按原机制响应停止和撤权。后台中断后只能由用户恢复；恢复仍须重验原绑定，不可用则提示重新检测。丢失回执不得盲重发。
5. **时间与历史。** [data-sources](../../apps/extension/src/runtime/execute.ts) 保留 `cite:n`、来源页、时间、原文档及可选的本地媒体版本号。直接视频在 [openCitation](../../apps/extension/src/chat/page.ts) → [seek](../../apps/extension/src/platform/page-access.ts) 中验证同一窗口、页、文档、媒体版本和可定位范围后，只设置 `currentTime`，不调用 `play()`。失效时退到来源摘录，不跳其他视频。iframe 时间显示为不可跳播的定位文字，提供摘录，不点击站点链接。旧时间引用维持两站路径。更新 [历史投影](../../packages/core/src/projection.ts)，问答和 Agent 都识别「总结视频」，不把它重写成网页总结或附加授权。

**数据边界。** 新增字段兼容旧记录，无新表、索引、设置或缓存。仅点击后向用户配置的模型发送当前字幕/时间稿及固定流程所需的页面上下文；不发媒体下载地址、签名参数、控件值、cookie 或其他轨。没有独立的字幕原文存档；现有 [toCitation](../../packages/core/src/citations.ts) 会给**每块**保留摘录、锚点和时间，回答也可能复述原文，不能宣称历史不含字幕。实现时同步[隐私说明和商店申报](../privacy.md)，说明检测时的本机读取及点击外发；日志只记失败分类、计量和耗时。历史 schema 是严格校验：回退先关闭探测/入口，保留新增字段的解码和安全失败处理，不能让旧代码把整个会话判坏。

## 6. 实施顺序与验收

| 阶段 | 变更和可检验的完成条件 |
| --- | --- |
| 0 · 验证检测器 | 先用仿写的脱敏夹具验证 §2，分别量原生轨和文字稿命中、误报及耗时。用真实扩展隔离世界再测 `textTracks`、异步换播放器、版本跨注入复核和撤销，不以本次网页观测代替。未通过不接入口。 |
| 1 · 原生轨端到端 | `packages/adapters` 读取与校验 → 页面端口及 `createPage` → 独立按钮 → 后台严格重读 → 总结、时间引用与历史。先写失败测试。用本机模拟服务核对收到的字幕与时间，点击前和过期点击均为零模型请求。 |
| 2 · 可见文字稿 | 用同一契约接入三种结构，补 MIT 跨域框只读时间、WWDC 短轨和 Able Player 混合行；用户展开后出现、收起后撤销。逐站记录适用条件，未实测的站点不声称支持。 |
| 以后另审 | CS50 一类只有外部字幕文件的页面：如果要扩大覆盖，另做用户主动核验来源与文件的流程。核验成功前仍不出现「总结视频」。不要让检测自动请求任意 `<track src>`、下载字幕或读私有播放器接口。 |

**必测反例与标准：**

- **判定。** `cues=null`、零行、纯音效、元数据、片段轨、乱序、重复、缺时间、多个播放器、直播、隐藏/虚拟稿、同一字幕多语言、声明有轨但加载失败。测 2/3 条、39/40 字、20%/80%、10,000/10,001 行和总量边界。所有指定反例不显示；分别有可读的中文、英文和中英混合正例。不能用测试重复实现同一判定作为答案。
- **交互。** [ChatView 测试](../../apps/extension/src/ui/ChatView.test.tsx) 覆盖有无消息、未配置、草稿、未加入选区、附件、Agent、重复点击与窄栏；320/380/592 px、中英、深浅色、键盘可操作。网页与视频同时有内容时给两者各埋一个标记，两个按钮的模型实收内容互不串用。保留[两站 E2E](../../apps/extension/e2e/video.spec.ts) 的禁自动、缓存、广告、换片与追问。
- **生命周期。** [page-access](../../apps/extension/src/platform/page-access.test.ts)、[execute](../../apps/extension/src/runtime/execute.test.ts)、[chat-store](../../apps/extension/src/platform/chat-store.test.ts) 覆盖同址重载、换源、关闭稿件、断线、撤权、迟到结果、历史重开、后台中断、恢复、原标签关闭和在别的窗口点时间。已失效请求不读正文、不发模型、不误跳，旧历史仍可读。
- **性能与真实使用。** 以最新 `main` 同机对照。无视频页、10,000 条字幕和频繁更新的页面分别量探测到按钮 P95、输入延迟、网页长任务和内存。检测不产生额外网络请求、模型调用、播放或字幕偏好变化；开关侧栏、切换标签各 20 轮，停用后无新增活动端口、监听、观察器或轮询。跑 `pnpm check`、`pnpm test`、`pnpm build`、`pnpm test:e2e`、`pnpm size`、`pnpm bench`、`pnpm bench:memory`，不放宽[既有门槛](../code-standards.md#性能门槛)。在 Chrome / Edge 干净配置上复核公开正反例，取得授权后再用真实模型验收总结质量。实现 PR 同步[侧栏](../subsystems/sidepanel-chat.md)、[读页](../subsystems/page-reading.md)、[固定流程](../subsystems/fixed-flows.md)、[后台](../subsystems/agent-runtime.md)、[视频](../subsystems/video-summary.md)及[性能](../subsystems/perf-bench.md)参考。

## 待 owner 确认

建议接受「仅本机被动检测，宁可漏掉未展开稿件，也不自动发请求」作为首版边界；跨域播放器只在父页面文字稿已明确归属时提供总结和时间参考，不承诺跳播。未同意前不实施。

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-30 | 新增通用视频总结草案，记录公开站点实测、入口条件、两类只读来源和严格总结路径。 | owner 要求确认能总结后才显示按钮；具体范围及技术方案待审。 |
