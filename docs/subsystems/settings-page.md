# 设置页

独立的设置页 `options.html`（[入口](../../apps/extension/entrypoints/options/index.html)，`manifest.open_in_tab`，WXT 生成
`options_ui`），在新标签页里打开。侧边栏的齿轮按钮和模型菜单的"管理模型服务"经
[openOptions](../../apps/extension/src/platform/open-options.ts) 打开它：已打开就切到那个标签页。设计见
[多个模型服务商计划](../plans/2026-12-21-multi-provider-settings.md) §3.6 与
[原型](../design/prototypes/2026-12-21-model-providers.html)。

## 事实来源

- 三个存储键的结构与规则见[模型网关](model-gateway.md)。设置页是 `providers` 唯一的写入方（保存时整体写入），
  也写 `model-choice` 和 `provider-status`，读写都经 [settings.ts](../../apps/extension/src/platform/settings.ts)。
- 网页翻译另用 `chrome.storage.local` 的 `translation-settings` 键，经 [translation-settings.ts](../../apps/extension/src/platform/translation-settings.ts) 校验、串行合并写入和订阅。只在缺键时默认跟随模型、跟随回答语言、并发 2；读取失败或值损坏返回 `null`，不覆盖、不发送网页内容。
- 页面状态在 [state.ts](../../apps/extension/src/options/state.ts) 的 store 里：已保存的设置（`saved`）、草稿（`draft`）、
  所选模型、测试结果，以及只在页面里的东西：地址框的原文、试探模型、检测结果、进行中的测试、获取列表的比较结果、
  "新"标记、筛选、搜索、参数抽屉、保存错误、缺授权的 origin。检测结果不保存。
- 纯规则在 [rules.ts](../../apps/extension/src/options/rules.ts)：重新获取列表的合并、保存前的规范化与校验、保存后清理
  `model-choice` 与 `provider-status`、三个一组的并发池。

## 运行路径

- 路由用 `location.hash`：`#/models`（模型服务）、`#/preferences`（偏好设置）与 `#/data`（对话与数据），见 [OptionsApp](../../apps/extension/src/options/OptionsApp.tsx)。
  窄窗口下导航收到顶部，服务商列表与详情分两级。
- [首次连接](../../apps/extension/src/options/ModelsPage.tsx)：侧栏传入 `#/models/connect/<随机令牌>` 时，仍用同一份服务商草稿、API 选择、可选 Key 和模型列表。底栏从当前服务商已启用的模型中选一个，手动添加模型不自动测试；显示地址、费用提示，点测试后按原规则授权并发短请求。连接结果仅保留在页面，配置或模型变更时作废并中止旧请求。成功只说明短请求可用，不证明支持图片或 PDF。
  只有「保存并返回原网页」会按原校验和保存路径写配置、测试结果并选用模型。测试失败可重试；取消返回时不保存，保留设置页未保存的编辑。保存或选择失败不发返回信号。普通入口没有令牌，仍按下面规则操作。
- [模型服务顶部](../../apps/extension/src/options/ModelsPage.tsx)的两个[可搜索模型菜单](../../apps/extension/src/ui/ModelPicker.tsx)只列已保存设置里已启用服务商的已启用模型。默认模型用于问答、总结和 Agent，与侧栏共用 `updateChoice`。选模型和参数抽屉里的推理强度都立即写入，不经过保存条。
- “翻译模型”只用于右键网页翻译，可跟随默认模型或单独保存服务商和模型 ID。固定引用被删除或停用时保留原引用，提示重选，不改用默认模型。用户可以在菜单底部明确改回跟随。
- [网页翻译设置](../../apps/extension/src/options/TranslationOptions.tsx)折叠时显示实际目标语言和已保存的并发数。目标语言可固定，或跟随回答语言（没有提问，取 `outputLang().tag`）。最大并发是所有标签页同时在途的批次数，直接输入 1–32 的整数，按 Enter 或离开输入框保存；非法输入提示且不覆盖已保存值，Esc 撤销输入。翻译设置不动服务商草稿。模型和语言下次开启翻译时生效，并发调整不打断已发出的请求。
- 草稿与保存（[drafts.ts](../../apps/extension/src/options/drafts.ts)、[SaveBar](../../apps/extension/src/options/SaveBar.tsx)）：
  草稿与已保存的设置不同时出现保存条。地址框输入时把推导出的默认协议地址写进草稿，框里保留原文。保存时规范化（默认协议没有地址
  而别的协议有时改用第一个有地址的协议，丢掉空的请求头行），校验名称、地址、请求头名称与额外请求体；在点击里先申请全部 origin，
  再 `saveProviders`，然后清掉指向已不存在的服务商、API Key、模型的 `model-choice` 与 `provider-status` 项。
  有未保存的更改时关闭标签页由 `beforeunload` 提示。
- 外部变化：`providers` 在别处被改了，没有草稿就重新读；有草稿时保留草稿，在保存条上说明保存会覆盖它们。
- 网络动作（[probes.ts](../../apps/extension/src/options/probes.ts)）：检测协议、获取模型列表、测试模型、测试 API Key 都在点击处理函数里
  先同步调用 `requestOrigins`（草稿的全部 origin），再经用草稿 origin 构造的
  [guarded fetch](../../apps/extension/src/platform/guarded-fetch.ts) 调用网关的 `detect`、`listModels`、`testModel`、`testKey`
  （[net.ts](../../apps/extension/src/options/net.ts) 懒加载，AI SDK 不进设置页首屏）。检测只给建议和各 API 的状态，不改草稿。
- [连接](../../apps/extension/src/options/Connection.tsx)可在填地址前后直接选择 API，不用先检测。点选写入草稿，优先使用该项成功探测到的地址（包括补 `/v1` 的结果），保留其他已配置地址与模型级覆盖。高级区可指定试探模型和逐协议地址。改地址或试探模型使旧检测失效。
- 参数抽屉的“能力”里，工具调用、推理、图片输入、PDF 输入各有自动、支持、不支持三档，随保存条写入；自动的依据见[模型网关](model-gateway.md)。
- 重新获取列表：新出现的标"新"（第一次获取不标），不在列表里但已启用的设 `listed: false` 显示"列表中已无"，不在列表里也没启用的删除，
  手动添加的模型不会因列表变动而删除，同 ID 会更新列表信息，不覆盖手动偏好。设置页和侧栏共用[厂商分组与搜索](../../apps/extension/src/ui/model-list.ts)，只改变显示顺序。按全名、别名、完整 ID、厂商、服务商搜索；[虚拟列表](../../apps/extension/src/ui/ModelWindow.tsx)分别计入分组标题和模型行高度。
- 测试结果经 `updateStatus` 的串行队列写入，三个一组并发，每个只改自己那一项。错误文字写入前再按这个服务商的秘密值脱敏，
  网络错误写成"连不上 {域名}"，并提示在代理工具里给这个域名加规则。
- API Key 保存后只显示末四位，输入框不回填。
- "偏好设置"（[PreferencesPage](../../apps/extension/src/options/PreferencesPage.tsx)）：每项改动立即写入，不经过保存条；系统提示词停止输入 400 ms
  后写入，离开输入框或页面时补存。各项的作用见下一节。
- "对话与数据"上方是[视频总结](video-summary.md)的四个开关（[VideoSwitches](../../apps/extension/src/options/VideoSwitches.tsx)），不经过保存栏。自动总结只影响 YouTube 和 B 站。X 入口默认关闭，旧设置保留已有三项；开启后已打开的页面需刷新，关闭后撤下现有入口并中止请求。
- "对话与数据"（[DataPage](../../apps/extension/src/options/DataPage.tsx)）分别确认后发送 `clear`（删除对话，保留录制）或 `clear-recordings`（停止录制任务并清空录制，保留对话）。后台只接受设置页的这两种命令，
  其他命令仍只接受侧边栏（[background](../../apps/extension/entrypoints/background.ts) 的 `accepts`，按 origin 加 pathname 核对，
  忽略 hash）。

## 偏好设置

- `chrome.storage.local` 的 `preferences` 键，只经 [preferences.ts](../../apps/extension/src/platform/preferences.ts) 读写。每个字段单独校验，
  损坏的字段回到默认值，其他字段不变。写入排队，每次基于最新值合并。
- **外观与字号**：[appearance.js](../../apps/extension/public/appearance.js) 在 `<head>` 里同步执行，首次绘制前设好 `<html>` 的 `data-theme` 和
  `data-text-size`，并跟随系统明暗。它读的是 `localStorage` 里的副本，由 [setUpPage](../../apps/extension/src/ui/page-setup.ts) 按存储改正；
  存储读不到时副本不动。样式只看 `data-theme`，不写 `prefers-color-scheme`；字号一律用 rem。
- **界面语言**：`chrome.i18n` 不能在运行时换语言。选了固定语言时，[i18n.ts](../../apps/extension/src/ui/i18n.ts) 读包内对应的 `messages.json`，
  `msg()` 改查它；读不到就用浏览器的语言。换语言要重新加载页面：设置页立即加载，侧边栏在输入框有文字，或添加了标签页、选段、文件、录制草稿或正在操作录制面板时不加载，
  下次打开生效。[视频总结框](video-summary.md)向后台要文案。后台每次生成总结标题时现读。
- **回答语言与系统提示词**：每次运行开始时读取，见[固定流程](fixed-flows.md)。

## 验证

- `pnpm --dir apps/extension exec vitest run src/platform/open-options.test.ts src/chat/chat.test.ts src/ui/ChatView.test.tsx` 覆盖同窗口复用、关闭、导航、同址重载、跨窗口、草稿与会话变更。`settings.spec.ts` 的首次连接用例核对短请求不带问题，回原页后明确发送才收到问题。
- `pnpm --dir apps/extension exec vitest run src/options`：[规则](../../apps/extension/src/options/rules.test.ts)与
  [页面](../../apps/extension/src/options/OptionsApp.test.tsx)（草稿与保存条、立即生效的选择与推理强度、三个并发测试、
  重新获取的比较规则、偏好设置的保存、删除服务商后的清理、额外请求体校验、新服务商的保存条件、无需检测直接选 API、迟到结果、外部变化、删除所有对话）。
- `pnpm --dir apps/extension exec vitest run src/platform/translation-settings.test.ts`：[翻译设置](../../apps/extension/src/platform/translation-settings.test.ts)的缺键、损坏、并发合并、写入失败和订阅清理。页面测试另覆盖翻译模型失效、草稿隔离和非法输入。
- `pnpm test:e2e` 的 [settings.spec.ts](../../apps/extension/e2e/settings.spec.ts)：生产构建里保存服务商与 key、不再显示 key、
  不发请求；窄屏下用键盘选择翻译模型、输入并发数，重载后核对已保存值；齿轮打开设置页，已打开时切过去；测试构建里对本地假服务商检测、获取、测试、保存，回到侧边栏用它回答。
- [model-picker.spec.ts](../../apps/extension/e2e/model-picker.spec.ts) 覆盖手填旧数据、同名渠道、离线能力、暗色大字号和窄面板，并核对本地服务收到的协议、原始 ID 和实际推理档位。
- [preferences.spec.ts](../../apps/extension/e2e/preferences.spec.ts)：深浅色压过系统且首次绘制前生效、特大字号在 320 px 面板不横向溢出、
  换界面语言不丢草稿、视频总结框与总结标题的语言、系统提示词发给谁。
