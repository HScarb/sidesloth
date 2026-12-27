# 网页双语翻译

网页空白处的原生右键菜单只有一个开关。一次点击只授权当前文档，不需要侧栏或对话。模型、语言和并发的持久设置见[设置页](settings-page.md)，外发范围见[隐私说明](../privacy.md#网页双语翻译)。

## 开关与任务归属

- [后台](../../apps/extension/entrypoints/background.ts)在安装或更新时注册 `translate-page`，浏览器启动及界面语言改变时同步标题。开关文案跟随「偏好设置 → 界面语言」，不随翻译目标语言、回答语言或标签页状态改变。添加选段的 `selection` 菜单仍跟随浏览器。
- 在 Chrome 或 Edge 扩展商店等 [site](../../apps/extension/src/platform/page-access.ts) 不支持的页面点击翻译时，后台打开[本地提示窗口](../../apps/extension/entrypoints/translation-notice/main.ts)，说明限制和替代方法。不注入脚本、不调用模型，也不把原网址传给提示窗口。非顶框或点击网址与标签页不符的事件仍忽略。
- [toggleTranslation](../../apps/extension/src/translation/serve.ts)按标签页串行处理点击。核对点击网址、顶框和 `site`，先在该页隔离世界尝试 `stop()`，有任务就结束，恢复不依赖模型。没有任务才读取配置，把 [translate.js](../../apps/extension/entrypoints/translate.ts) 注入探针返回的 `documentId`，向同一文档下达 `start`。单独注入文件只注册入口，不读页。菜单事件本身没有 `documentId`，同址刷新发生在首次探针之前时无法区分两份文档。
- [页面端](../../apps/extension/src/translation/page.ts)保留显示状态和本轮请求。关闭侧栏不影响阅读；文档隐藏时不再派发新文字。`pagehide`、替换 `body`、路径、查询或哈希路由改变时清理；只有能定位到本页元素 ID 或命名锚点的片段按普通目录跳转处理。页面不保活后台，空闲时没有翻译端口。后台在途丢失不重放，已显示部分可用原菜单移除。
- 撤销主机权限时保守地取消所有网页翻译，包括空闲阅读。向已注入的页面发停止消息，不再注入脚本。后台同步换掉 `storage.session` 的失效标记，防止丢了通知的旧文档在重新授权后继续发文字。注册新任务时不会把旧标记当授权。

## 段落与恢复

[observeTranslation](../../packages/perception/src/translation.ts)先监听变化，再分片遍历结构。用 `IntersectionObserver` 找进入视口的块，按直属连续行内文字分段，嵌套块、表格单元格不归上层。高容器内的多个直属段落用各自的 Range 复核位置。只对候选块检查可见性；不读表单控件、编辑区、代码块、公式和 `translate=no` 区。行内代码与形似占位符的原文留在本地，翻译时只出现编号。语言检测可靠且与目标相同时跳过。

`MutationObserver` 合并更新，按原文和边界复用段落。派发前和写入帧内都核验原文；先读后写。每段在原文之后插入空宿主，译文只在封闭 Shadow DOM 内作为纯文本。恢复删除持有的节点而不改写原页面，不会把网站新内容回滚。跨脚本以隔离世界的 [WeakSet](../../packages/perception/src/translation-host.ts) 确认宿主身份，不凭页面的属性认领。[actor](../../apps/extension/entrypoints/actor.ts) 不进入这些根，仍能读取网站自己的控件和封闭根。译文会改变高度，控件位置仍须照常复核。

不是全站通用的排版引擎：没有独立布局盒、极深或碎片很多的内容可能跳过。iframe、站点 Shadow DOM、OCR、视频字幕和纯译文模式不在此路径。问答、高亮仍走[页面读取](page-reading.md)。

## 模型与队列

1. 开启时解析一次目标和语言，不向页面下发接口、请求头或 Key。用服务商与模型 ID、协议、接口地址及撤权代号生成接收方指纹。固定模型失效不自动换服务商。改模型和语言从下次开启生效。
2. 页面端只排一个尚未取得名额的请求。[共享队列](../../apps/extension/src/translation/queue.ts)按等待次序发放名额。轮到后，[serveTranslation](../../apps/extension/src/translation/serve.ts)对发送者的确切文档执行带一次性编号的 `take`，同时核验注入权限；此时才决定该页要翻译的可见段落。不同页面不混批，调低并发不打断已有请求。
3. 每批最多 6 段、通常 1,500 字符；更长的单段最多 6,000 字符。每次开启累计至多 100 个逻辑批次、100,000 个原文模板字符。后台验证数据，重新解析相同模型，复核接收方指纹，交给 `guardedLlm` 和 [translateBatch](../../packages/core/src/translate.ts)。模型网关的换 Key 与 SDK 重试仍适用。仅有在途工作时保活，90 秒超时或端口断开即取消并归还名额。
4. 只回传校验通过的译文或本地化错误类别。段落标识和占位符不对就留原文，不按数组位置猜测。连续两批全无有效译文、请求报错或达到限额时停止派发，不自动拆单重试。
5. 同一文档复用成功的译文模板，按接收方、语言和页面路由隔离，最近使用优先，最多 256 项且键值共 65,536 个 UTF-16 单位，不持有节点或凭据。普通窗口显示原文后重新开启可命中；隐身窗口停用即清，刷新不复用。没有跨标签页或持久化译文缓存。

## 验证

- `pnpm test`：段落采集、重写、模型应答对齐、失败、设置和队列收缩。
- `pnpm test:e2e`：[翻译场景](../../apps/extension/e2e/translation.spec.ts)向真实后台派发菜单事件，用本机模型检查分流、跨窗口调度、中断、HTTP 和滚动；[设置场景](../../apps/extension/e2e/settings.spec.ts)验证键盘及保存。模拟事件不能代替原生菜单实点。
- `pnpm bench` 量注入；`pnpm build:e2e` 后运行 `node bench/perf/translation.ts` 检查默认与高并发下的重复请求、长任务和开关残留。见[性能 bench](perf-bench.md)。
