# 侧边栏

从工具栏打开对话。面板停在所选对话，切换标签页只改变输入框里的“当前页”，不会切换会话或停掉回答。
面板显示消息、接受输入、在用户点击时申请浏览器权限，并负责当前页章节和引用高亮。执行和保存回答由
[后台对话与 Agent](agent-runtime.md) 负责。

## 事实来源

- [WXT 配置](../../apps/extension/wxt.config.ts) 声明 MV3 权限和无弹窗的 `action`。
  [入口](../../apps/extension/entrypoints/sidepanel/index.html) 生成 `sidepanel.html` 和 manifest 的 `side_panel`。
- [createChat](../../apps/extension/src/chat/chat.ts) 的 `state` 是 UI 读的 Solid store（[类型](../../apps/extension/src/chat/types.ts)）。
  `storage.session` 的 `panel:conversation:<windowId>` 记录本窗口的会话 id。消息和历史来自
  [createChatStore](../../apps/extension/src/platform/chat-store.ts)，面板只读对话，只写附件；空白对话还没有记录。
- [settings](../../apps/extension/src/platform/settings.ts) 读 `chrome.storage.local` 的 `providers`、`model-choice`、
  `provider-status` 三个键（见[模型网关](model-gateway.md)），[App](../../apps/extension/src/ui/App.tsx) 在任一键变化时重读三个键，
  菜单和 Agent 开关随之更新。侧边栏只写 `model-choice`。`panel:mode` 单独记住用户上次选择的问答或 Agent。
- [msg](../../apps/extension/src/ui/i18n.ts) 按[偏好设置](settings-page.md#偏好设置)或浏览器语言读取 en 或 zh_CN。浏览器已有标题栏，面板不再重复显示字标；
  空白对话用[独立树懒图形](../../apps/extension/public/brand/)，和[烟灰](../../apps/extension/src/ui/palette.css)色板一起跟随偏好设置或系统的明暗。

## 运行路径

[后台入口](../../apps/extension/entrypoints/background.ts) 的 `action.onClicked` 直接用被点击的 `tab.id` 调 `sidePanel.open`，
此前没有异步等待，保留用户手势。打开后发送带 `windowId` 的 `targetChanged`。新面板也会主动
[查询本窗口的活动页与权限](page-reading.md)，不用等这条通知。

[main](../../apps/extension/entrypoints/sidepanel/main.tsx) 挂载 [App](../../apps/extension/src/ui/App.tsx)，
输入框可用时记录 `sidesloth:input-ready`。面板从本窗口记住的会话直接读取最近 50 条，只有末条回答还在运行时才订阅后台。

- [ChatView](../../apps/extension/src/ui/ChatView.tsx)：对话区下面是设置、历史、新对话和输入框。齿轮按钮经
  [openOptions](../../apps/extension/src/platform/open-options.ts) 打开[设置页](settings-page.md)：已打开就切到那个标签页，
  否则新开。侧边栏不再有设置界面。
- [上下文建议](../../apps/extension/src/ui/suggestions.ts)只看已附资料的种类和数量，不读正文、不查询其他标签页、不调用模型。
  空对话最多三项，已有消息后收进输入框上方的“快捷操作”。已加选段优先于 PDF、图片、文本文件，最后按网页数量区分单页和多页；无资料不显示建议。
  录制草稿、发送或回答中、等待审批、截图或文件处理中、没有模型、附件不支持、所附网页不可读或待授权时不提供建议。
  选择只填入输入框，已有内容换行追加，不改问答 / Agent 模式；按 Enter 或点发送才发。
  “和其他网页对比”先打开标签页选择器，成功加上另一页才填入对比表问题；问答只读附带的页面，不让模型列举标签页。
  仅附当前页时，未编辑的单独总结建议在发送时走固定总结；输入框上方的“总结此页”仍可直接发固定总结，两者都不改上次选择。
- “提取为 Markdown”和“提取正文”是直接操作，不是填草稿的建议。[sendMarkdown](../../apps/extension/src/chat/chat.ts) 只带本次目标，不提交输入框或附件，不改所选模式。空会话和输入框上方均有入口；无模型也可本地提取。执行状态和结果出现在[对话消息](../../apps/extension/src/ui/MessageList.tsx)中，不自动跳转。
- 结果上的文件名按会话和版本加载[阅读器](../../apps/extension/src/ui/documents/Reader.tsx)，不触发下载或发请求。复制、导出和源码使用同一份 Markdown；预览只解析邻近章节。目录和汇总清单分段展示，定位只用原始锚点，来源失效不猜测其他文档。补读和按章汇总先在侧栏确认接收方和范围，再回到对话运行，原件仍可打开。
- 结果和预览的引用只把该版本的文本副本加入草稿，默认取消重复附带的当前页，保留问题和已选材料。相同版本去重，未改变页面选择时移除最后一个引用会恢复之前的当前页选择。发送走下述文件额度和截断提示，模型变更时拒绝在途发送；草稿和已发送消息上的文件名仍指向完整原件。文稿被清理后不重新读网页替代。
- 点当前页标签看网址、读取状态、授权和读取按钮；主动读取后在浮层里显示[章节](../../apps/extension/src/ui/PageOutline.tsx)。
  这次读取只服务于面板，和后台答题时的读取分开。问答附带未授权的当前页时先打开浮层。
- [TabPicker](../../apps/extension/src/ui/TabPicker.tsx)：词首 `@` / `＠` 在组字结束后按光标前的词筛选，选中即删词、收起，没有匹配时 Enter 仍可发送。
  输入框左下角的 `+` 打开同一个列表：可连续勾选，按标题或域名筛选，下面固定有“截取网页”和“上传文件”，方向键走到底就到它们；Esc 返回加号。
  图标来自 `/_favicon/`（`favicon` 权限），浏览器从本地给出，网站收不到请求。打开时 [referenceTabs](../../apps/extension/src/platform/tab-references.ts)
  只查询一次本窗口，按 origin 查授权，不注入。选中带锁项时申请单站权限，拒绝不添加。只渲染可见行和少量邻行，关闭释放列表。
- 引用栏最多两行。当前页跟随活动标签页，其余按添加顺序，重复的当前页只算一次，共最多五页。点标题切页，× 移除，空输入框 Backspace 移除最后一项。
  只有单独附带当前页时显示总结。发送时重新查引用，关闭或移出窗口的移除并提示，导航后的以最新标题、网址发送。
  发送成功保留其他引用，有余位时重新附上当前页；新建和切换会话清空。部分读取失败时回答下方显示跳过的页面和原因。
- 选段：当前页有选中文字时，“总结此页”旁出现“添加选段”，点了才进入输入框上方的列表；移除或发送后，网页上仍选着就再出现。
  也可以来自网页右键菜单。每条消息最多 10 段、合计 6,000 字符（[上限](../../apps/extension/src/platform/excerpt-limits.ts)），
  超出时截断或拒绝并提示。编号移除后不变。有选段时不显示总结；空输入框 Backspace 依次移除文件、选段、页面。
  发送成功清空，失败保留，切换或新建对话清空。点列表或已发消息里的选段，按文字首尾回到原文高亮，找不到时显示摘录。
- 文件：加号上传、拖到面板任意处或粘贴，最多 5 个，图片和 PDF 合计 10 MB，文本合计约 24,000 token。
  [createFiles](../../apps/extension/src/chat/files.ts) 逐个处理，后一个才知道前一个占了多少；拒绝的逐条说明原因，不影响同时选的其他文件。
  [prepare-file](../../apps/extension/src/chat/prepare-file.ts) 懒加载：图片交给[一次性的 Worker](../../apps/extension/src/chat/image-worker.ts)
  缩到长边 1,568 像素、铺白底、重新编码；PDF 只查文件头；其他文件按 UTF-8、再按 GB18030 解码，含空字节或解不开的拒绝，放不下的截断并标出保留的百分比。
  发送时先写进 `attachments` 再发命令：被明确拒绝就删掉，结果不明（`failed`）时保留，因为消息可能已经存下。发送成功清空，失败保留，切换或新建对话清空并丢弃迟到的结果。
- 所选模型的图片或 PDF 能力是“不支持”时，已有的对应文件标出来、不能发送，给“换一个模型”和“移除它们”；未知时照常发送，
  被服务商以“请求无效”拒绝且对话里有图片或 PDF 时，在错误下面提示可能的原因。
- 截图：[createCapture](../../apps/extension/src/chat/capture.ts) 同时只有一次。点过菜单后键盘焦点在面板，所以 Enter（整个画面）和 Esc（取消）
  两边都接。过程见[页面读取](page-reading.md#截图)。
- 右键菜单：[后台](../../apps/extension/entrypoints/background.ts)在点击里先打开面板，再把浏览器给的 `selectionText` 写进
  `storage.session` 的 `panel:excerpt:<windowId>`。换行已被浏览器合并成空格；可编辑区域的文字记为空，面板提示不能添加。
  面板恢复完对话后读一次，之后听 `storage.onChanged`，取走即删，按时间只收一次；历史打开时先回到对话。
- [MessageList](../../apps/extension/src/ui/MessageList.tsx)：用户消息上的页面和模式取自发送时的记录，不随标签页改变。
  发过的文件在显示时才从 `attachments` 读出，图片可点开看大图，已清理的只显示名称。
  回答按编号查本条消息的来源。其他标签页的引用用描边区分，点击按原标签页和文档定位；找不到或不唯一时显示摘录。
  具体授权、定位与退回规则见[页面读取](page-reading.md)。
  问答和总结有非空思考时，在正文上方单独显示思考块，思考期间替代“正在回答”。不显示 Agent 过程标题。
- [Work](../../apps/extension/src/ui/work/Work.tsx) 按 part 顺序显示过程与回答，结束时保留最后一段 Markdown 的节点，复制只取这段。
  运行与等待时强制展开，成功且有最终回答时收起。只有末条运行中的 Agent 回答显示工作时钟；等待、结束或离开时清理。
  [Steps](../../apps/extension/src/ui/work/Steps.tsx) 将连续的思考和工具分组，只在展开某一步时用 `toolOutput` 取正文。
  [思考](../../apps/extension/src/ui/work/Reasoning.tsx) 收起时预览流式末行，展开以纯文本分帧显示。停止、中断后不再闪光。
  每个 `approval-requested` 和对应的 `data-approval` 在折叠区外单独显示，
  按钮带回答 id 和审批 id。允许时由 [allowPage](../../apps/extension/src/chat/page.ts) 在点击里申请站点权限或加载休眠页，
  拒绝浏览器授权不会自动同意；跳过不请求权限。全部处理后由后台继续。
  [Approval](../../apps/extension/src/ui/work/Approval.tsx) 按原因显示四种卡片：授权或加载、确认动作、一起使用的网站、打开网址。
  卡片内容都由代码从页面取，不显示模型写的话。确认动作有“允许”“我自己来”“不允许”，只能由用户做的没有“允许”。
  回答结束后按执行记录写明经同意后执行了什么，或没有提交过，不转述模型的话。判定规则见[操作网页](page-actions.md)。
- [HistoryView](../../apps/extension/src/ui/HistoryView.tsx)：打开时先发 `running` 让后台完成中断清扫，再读列表索引。
  按本地日期分今天、昨天、更早，按更新时间倒序，每页最多 50 行。进行中、等你允许、被中断分别标记。
  鼠标悬停或键盘聚焦显示删除按钮；确认前不删除，进行中或等待中的对话先提示将停止。删除当前对话后回到空白对话。
- [ModelMenu](../../apps/extension/src/ui/ModelMenu.tsx)：在问答 / Agent 开关右边。按钮显示所选模型的显示名称，有推理强度时
  后面跟档位名。与设置页共用[模型选择器](../../apps/extension/src/ui/ModelPicker.tsx)，按厂商分组，显示完整名称、服务商和原始 ID，支持搜索，不支持工具调用的标"只能问答"、最近测试失败的标"测试失败"，都仍可选；
  所选模型有可用档位时，推理强度按钮按[模型网关](model-gateway.md)计算的档位显示；最后是"管理模型服务"。键盘打开时焦点落在选中项，
  上下方向键移动，Esc 关闭并回到按钮，推理强度用左右方向键换档。选择与推理强度经 `updateChoice` 立即写 `model-choice`，全局一份。
- 所选模型的工具调用能力是"不支持"（用户设置、有效测试、服务商声明或离线识别）时模式切回问答、Agent 开关锁上，输入框下面说明原因并给"换一个模型"
  （打开菜单）；没有可用模型时按钮显示"选择模型"，发送不可用，下面给"连接模型"。回答下方的模型名是开始回答时的显示名称。
- [首次连接](../../apps/extension/src/platform/open-options.ts)只复用本窗口设置页，切到模型服务时只传一次性随机令牌，不传草稿。`connectModel` 暂时移除跟随活动页的引用及与之重复的标签，保留问题、选段、文件等。保存或取消后，仍在原面板、原会话且草稿未改时，核对设置标签和原标签所属窗口、网址与顶层 `documentId`，符合才返回并恢复原先附带的当前页，用户仍需主动发送。换页、刷新、关闭标签或核验失败不附新页，提示重新选择。新草稿、切换会话和关闭面板撤销返回监听。

固定总结按上一条用户消息的 `kind` 识别。与视频框一样，只在开头正文段落紧跟顶层列表时显示细分隔线，不修改回答、复制或交接文本。

### 从视频继续提问

- [视频收件](../../apps/extension/src/chat/video-draft.ts)在会话恢复后接收本窗口一次性标识；超过 60 秒、视频或版本已变时不替换草稿。收件和发送都按标签页、文档、分 P 和缓存版本核对。只在用户点击发送后由后台重建内容，输入框里的预览不直接发给模型。
- 空白对话直接显示可移除的[总结或章节](../../apps/extension/src/ui/VideoContext.tsx)，与当前页分开。点时间只跳转；移除页面后不随问题主动加载字幕。问答和 Agent 都只在当前执行附带该参考，不将它变成用户输入、可点击的时间引用或网址授权。发送后会话仅额外显示视频来源和可选起点。
- 已有对话或未发送资料时先询问。另开对话只断开旧订阅，不停止后台回答；旧问题、页面选择、选段和已就绪的文件只暂存一份在面板内，点「返回原草稿」恢复。未完成的发送、录制或文件处理不允许被替换。关栏、清空或删除来源对话会释放暂存资料。通常的新建与切换对话仍按原规则清空当前草稿。

### 手动录制 API 请求

- `+` 和模式菜单之间的 API 按钮在空闲时提供「录制 API 请求」和「引用 DevTools Network」；手动录制中原位一键停止。选录制才打开[设置卡](../../apps/extension/src/ui/recording/RecordingPanel.tsx)。[面板控制器](../../apps/extension/src/ui/recording/client.ts)每次创建一个独立的[端口](../../apps/extension/src/recording/protocol.ts)，不依赖模型或 `chat` 订阅。`webRequest` 在安装时声明。打开设置不申请权限、不刷新、不监听，旧 `recording:restart` 标记不再读写。
- [后台入口](../../apps/extension/entrypoints/background.ts)只把本扩展侧栏的端口交给 [serveRecording](../../apps/extension/src/recording/serve.ts)。检查设置和开始时各核对一次[目标与站点权限](../../apps/extension/src/recording/target.ts)，与页面操作共用 `claim`。只在确认后监听。不按站点类别、网址关键词或表单特征拒录或停录。选刷新时至多刷新一次，核验同一窗口、标签、地址的新文档后才接收事件；此前的请求不回填。[标准](../../apps/extension/src/recording/timeline.ts)选 URL 参数、请求体和耗时与大小；详细和自定义全选再加请求头与响应头，可直接确认。手动、Agent 和存档共用 [recordingFields](../../apps/extension/src/recording/protocol.ts)，拒绝重复项和不支持的响应结构。正式扩展不改页面网络函数。
- [时间线](../../apps/extension/src/recording/timeline.ts)只接收顶层文档同源 Fetch/XHR。保留原路径、已选的原查询串、UTF-8 请求体或多值表单及有序标头，不保存整个浏览器事件。请求体限 64 KiB 或 4,096 个表单值。进行中只发送累计条数、核验状态及当前来源，结束时一次返回结果；[参数差异](../../apps/extension/src/recording/report.ts)按来源、方法和路径找上一次调用，只比较两次都能解析的同名参数。重复项按次序比较，JSON 只在看详情时展开比较；旧占位路径不推断。[结果页](../../apps/extension/src/ui/recording/Results.tsx)只显示一张时间线，按名称或 URL、方法、状态筛选，保留原请求编号，默认每页 20 条，可调整条数和跳页。有耗时时绘制本页瀑布图。[详情](../../apps/extension/src/ui/recording/RequestDetail.tsx)按需在右侧打开，窄栏原位切换。分栏保留 HTTP 方法，标头名称和值始终分列，名称不折行，长名称可悬停查看。详情通过[连续滚动](../../apps/extension/src/ui/recording/DetailList.tsx)按需显示，不按字符或条数分页。[JSON 树](../../apps/extension/src/ui/recording/JsonTree.tsx)按层展开载荷与录制原文，显示原始键顺序、重复键和数字字面量，非 JSON 正文按纯文本显示。展开状态不改变复制、引用或下载的内容。确认下载时始终导出整段，不受筛选或选择影响。正常停止或到限后由后台保存，失败时有提示，仍可导出。关栏不删除已完成的记录。
- 端口代表一次录制。切换标签不迁移目标，切换会话不归入草稿。同源和跨源导航都由 [createCapture](../../apps/extension/src/recording/capture.ts) 处理：换页时立即撤下旧文档监听，状态条保留停止入口。仅在原窗口和标签里重新核验站点权限和顶层文档，按新来源绑定监听。核验期间不补录，旧回调不能改新文档的记录。不重新刷新或重置限额。用户停止、核验失败、撤权、移窗、关闭标签或达到 10 分钟、500 条或 5 MiB 上限，释放端口、占用、监听与定时器。每次开始请求、收到标头或完成时按时间线数组的紧凑 JSON UTF-8 字节增量计量。超出预算时停止并保留此前数据；每组标头上限 1,024 项。未完成的请求标为不完整，在手动录制中放弃或关栏丢弃本次结果；意外断线提示中断，不重连。
- [历史抽屉](../../apps/extension/src/ui/HistoryView.tsx)默认显示会话。切到 [API 录制](../../apps/extension/src/ui/recording/HistoryRecordings.tsx) 分页取索引；[详情](../../apps/extension/src/ui/recording/HistoryDetail.tsx)才读时间线。列表标起始来源，跨站结果按请求显示实际来源，可回到来源或引用会话。删除需确认；会话中的已删除录制不再提供跳转。
- 手动结果只向原[草稿](../../apps/extension/src/chat/recordings.ts)放可移除的本地引用，不顺带附上当前页。手动和 Agent 历史共用[引用操作](../../apps/extension/src/ui/recording/ShareFooter.tsx)：可引用当前请求、勾选本页或跨页全选筛选结果。勾选项优先于当前行，两者都没有时先预览匹配项。按[原文证据行](../../apps/extension/src/recording/share.ts)分批，每次最多 20 条、8,192 字符，单条超限明确标出，选择一批后才加入草稿。替换已有不同引用时确认。草稿用限高区域展示本批原文，可回到同一历史详情复核实际来源、原文和接收方。预览文本只在面板内存中，发送协议仍只带录制 ID、请求索引与接收方绑定。点击发送才授权；Enter 和建议项不会代发。切换模型要重新选择。切换会话不能接收旧草稿的结果。

### 引用 DevTools Network

- [引用面板](../../apps/extension/src/ui/recording/NetworkPanel.tsx)按需加载。打开 API 菜单不探测。选引用才检查 F12 和普通窗口的当前活动页，用户核对站点并确认后才读取整份可用日志。未连接可以重新检测或改用手动录制，没有可用模型仍可检查和复制。
- [DevTools 页](../../apps/extension/src/network/devtools.ts)不监听新增请求。[本机过滤](../../apps/extension/src/network/filter.ts)保留 HTTP(S) 请求，不按发起框架、目标站点或资源类型筛掉跨站、子框架和历史页面的请求。原日志不离开该页。忽略 URL 凭据、文件、响应正文和非许可标头，遮盖常见敏感值；复制的内容仍可能包含个人信息。先取最近的至多 500 行和 5 MiB，再按已知时间及原顺序排列。未确认的字段不参与参数差异。
- 共用 [NetworkResults 和录制检查器](../../apps/extension/src/ui/recording/Results.tsx)，首次 12 条，无预选。筛选和查看详情不重新读取，勾选优先于详情，均无则预览全部匹配项。预览可加过滤后的参数、请求体、媒体类型和耗时；基础行是编号、目标来源、方法、路径和状态。分批限制同录制。刷新前提示清除勾选，成功才替换列表，不改草稿；清空 F12 不撤回已读取副本。
- [连接](../../apps/extension/src/network/client.ts)与聊天订阅独立。加入一批时 DevTools 页用快照重新计算证据，核对预览后释放整表，只留一次性授权。[草稿](../../apps/extension/src/chat/recordings.ts)与存档引用、待录制配置互斥；普通录制停止不会覆盖它。默认关闭网页上下文，点击发送才交出凭据。更换接收方、切换目标或关闭 F12 后保留问题，要求移除或重新选择。切换对话、移除引用和关闭侧栏释放授权。无录制归档或历史恢复入口。

### Agent 录制

- 在 Agent 模式的同一设置卡预配置，或在审批卡中核对申请。待录制标记持有一次性授权提案；发送或批准时后台重验，未就绪没有动作。升级只能增加后续本机录制的字段，不重复刷新，也不授权自动发送明细。[运行标记](../../apps/extension/src/ui/recording/Indicators.tsx)提供停止和接手，后者先结束 Agent，再显示默认不刷新的手动设置。
- 关栏后任务继续，工具栏显示 `REC`；只有暂停中的录制时显示 `Ⅱ`。重开面板用 `running` 读取当前任务，不借用聊天订阅。批准、暂停、归档和中断见[后台录制](agent-runtime.md#录制与逐轮授权)。

## 状态与生命周期

- Enter 发送，Shift+Enter 换行，输入法组字时不发。草稿只在面板内，普通发送等后台回执成功、草稿仍是原版才清空。
  新对话或另选对话清空草稿、关闭浮层。切换对话和关闭面板断开订阅，不向后台发停止命令。
- [subscribe](../../apps/extension/src/chat/stream-text.ts) 每次用新 `chat` port 发 `attach`，收到快照才接收同一运行的新序号增量。
  文字和分组进度每帧最多写一次 store。意外断线退避重连，`idle` 或 `end` 后重读数据库；旧端口和旧选择的回调不会回写。
- `BroadcastChannel("sidesloth-chats")` 通知未订阅的面板重读当前对话；历史打开时刷新列表。关闭历史即释放列表并作废未完成的查询。
  销毁时撤销监听、观察器、帧、重连计时器和端口。
- `running` 显示慢速呼吸圆点，可随时停止。`waiting` 可以逐项处理、停止或输入新消息。
  `done` 显示复制按钮和模型名；`stopped` 保留已有文字。只有末条 `interrupted` 回答能继续（Agent）或原位重新生成（问答）；
  用尽步数或时长也可继续。过长提示新建对话；截断、被过滤、模型无输出、原页已变、读取超时和服务商错误分开提示，
  截断与服务商错误下面附具体信息。

## 约束

未打开的工具正文和标签页列表不进入响应式 store。消息按 50 条加载更早的记录，屏外跳过布局，读者上滚后不强制跟随新文字。
[Markdown](../../apps/extension/src/ui/markdown.tsx) 按需加载，[解析器](../../apps/extension/src/ui/markdown-parse.ts) 的结果用 Solid 按位置更新；
不用 `innerHTML`，图片只显示替代文字，外链只允许 http(s) 且带 `rel="noopener noreferrer"`，未登记的编号不能点击。
长回答和展开的工具正文分帧渲染；工具正文只作文本，不执行标记。系统要求减少动态效果时不播放呼吸和浮层动画。

## 失败与兼容

最低 Chrome / Edge 116。缺少 `tab.id` 时跳过打开。新窗口或浏览器重启后从空白对话开始。会话校验或历史读取失败时提示错误，
不展示半解析的消息。未收到发送回执或已有三个运行时保留输入，不自动重发。设置读不出和未配置服务商分别提示。
工具支持未知时允许试用 Agent；明确不支持时禁用开关，给出换模型入口，问答和上下文建议仍可用。存储升级和运行恢复见
[后台对话与 Agent](agent-runtime.md)。

## 验证

- 录制：[生产联动用例](../../apps/extension/e2e/recording/linked.spec.ts)核对预览与实际发送、追问、关栏、升级和后台强制中断。`pnpm --dir apps/extension exec vitest run src/recording src/ui/recording`。生产构建后运行 `pnpm exec playwright test apps/extension/e2e/recording --workers=1`，用全新临时配置在首次启动内核对确认前无监听、刷新、请求、真实下载、关栏停止与换页核验后继续。站点撤权由单测覆盖。

- `pnpm --dir apps/extension exec vitest run src/ui src/chat`：[面板交互](../../apps/extension/src/ui/ChatView.test.tsx)、
  [Markdown 流式更新](../../apps/extension/src/ui/markdown.test.tsx)、
  [控制器与断线重连](../../apps/extension/src/chat/chat.test.ts)、[文件的处理](../../apps/extension/src/chat/files.test.ts)与[显示](../../apps/extension/src/ui/Files.test.tsx)；`pnpm check` 检查 Solid 规则与 WXT 类型。
- `pnpm build`、`pnpm test:e2e`：[面板](../../apps/extension/e2e/panel.spec.ts)、[历史与摘录](../../apps/extension/e2e/restore.spec.ts)、
  [设置页与模型菜单](../../apps/extension/e2e/settings.spec.ts)、[服务商请求范围](../../apps/extension/e2e/chat.spec.ts)、
  [本地服务商与后台运行](../../apps/extension/e2e/runtime.spec.ts)、[选段](../../apps/extension/e2e/selection.spec.ts)、[文件](../../apps/extension/e2e/attachments.spec.ts)、[截图](../../apps/extension/e2e/capture.spec.ts)。真实浏览器权限框需在 Chrome / Edge 手动确认。
- `pnpm size`、`pnpm bench`、`pnpm bench:memory`：首屏依赖、输入延迟、恢复和长任务见[性能 bench](perf-bench.md)。
