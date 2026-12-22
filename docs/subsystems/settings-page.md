# 设置页

独立的设置页 `options.html`（[入口](../../apps/extension/entrypoints/options/index.html)，`manifest.open_in_tab`，WXT 生成
`options_ui`），在新标签页里打开。侧边栏的齿轮按钮和模型菜单的"管理模型服务"经
[openOptions](../../apps/extension/src/platform/open-options.ts) 打开它：已打开就切到那个标签页。设计见
[多个模型服务商计划](../plans/2026-12-21-multi-provider-settings.md) §3.6 与
[原型](../design/prototypes/2026-12-21-model-providers.html)。

## 事实来源

- 三个存储键的结构与规则见[模型网关](model-gateway.md)。设置页是 `providers` 唯一的写入方（保存时整体写入），
  也写 `model-choice` 和 `provider-status`，读写都经 [settings.ts](../../apps/extension/src/platform/settings.ts)。
- 页面状态在 [state.ts](../../apps/extension/src/options/state.ts) 的 store 里：已保存的设置（`saved`）、草稿（`draft`）、
  所选模型、测试结果，以及只在页面里的东西：地址框的原文、试探模型、手动地址模式、检测结果、进行中的测试、获取列表的比较结果、
  "新"标记、筛选、搜索、参数抽屉、保存错误、缺授权的 origin。检测结果不保存。
- 纯规则在 [rules.ts](../../apps/extension/src/options/rules.ts)：重新获取列表的合并、保存前的规范化与校验、保存后清理
  `model-choice` 与 `provider-status`、三个一组的并发池。

## 运行路径

- 路由用 `location.hash`：`#/models`（模型服务）与 `#/data`（对话与数据），见 [OptionsApp](../../apps/extension/src/options/OptionsApp.tsx)。
  窄窗口下导航收到顶部，服务商列表与详情分两级。
- "使用的模型"（[ModelsPage](../../apps/extension/src/options/ModelsPage.tsx)）只列已保存设置里已启用服务商的已启用模型（后台按已保存的
  设置解析选择），改了立即经 `updateChoice` 写入，不经过保存条。参数抽屉里的推理强度同样立即写入。
- 草稿与保存（[drafts.ts](../../apps/extension/src/options/drafts.ts)、[SaveBar](../../apps/extension/src/options/SaveBar.tsx)）：
  草稿与已保存的设置不同时出现保存条。地址框输入时把推导出的默认协议地址写进草稿，框里保留原文。保存时规范化（默认协议没有地址
  而别的协议有时改用第一个有地址的协议，丢掉空的请求头行），校验名称、地址、请求头名称与额外请求体；在点击里先申请全部 origin，
  再 `saveProviders`，然后清掉指向已不存在的服务商、API Key、模型的 `model-choice` 与 `provider-status` 项。
  有未保存的更改时关闭标签页由 `beforeunload` 提示。
- 外部变化：`providers` 在别处被改了，没有草稿就重新读；有草稿时保留草稿，在保存条上说明保存会覆盖它们。
- 网络动作（[probes.ts](../../apps/extension/src/options/probes.ts)）：检测协议、获取模型列表、测试模型、测试 API Key 都在点击处理函数里
  先同步调用 `requestOrigins`（草稿的全部 origin），再经用草稿 origin 构造的
  [guarded fetch](../../apps/extension/src/platform/guarded-fetch.ts) 调用网关的 `detect`、`listModels`、`testModel`、`testKey`
  （[net.ts](../../apps/extension/src/options/net.ts) 懒加载，AI SDK 不进设置页首屏）。"采用检测结果"把有回应的协议地址写进草稿，
  没回应的清空；地址在 `api.openai.com` 且 Responses 可用时默认协议设为 Responses。
- 重新获取列表：新出现的标"新"（第一次获取不标），不在列表里但已启用的设 `listed: false` 显示"列表中已无"，不在列表里也没启用的删除，
  手动添加的不受影响。模型列表一律按固定行高窗口化渲染。
- 测试结果经 `updateStatus` 的串行队列写入，三个一组并发，每个只改自己那一项。错误文字写入前再按这个服务商的秘密值脱敏，
  网络错误写成"连不上 {域名}"，并提示在代理工具里给这个域名加规则。
- API Key 保存后只显示末四位，输入框不回填。
- "对话与数据"上方是[视频总结](video-summary.md)的三个开关（[VideoSwitches](../../apps/extension/src/options/VideoSwitches.tsx)），立即生效，不经过保存栏。
- "对话与数据"（[DataPage](../../apps/extension/src/options/DataPage.tsx)）先确认，再向后台发 `clear`；后台只接受设置页的 `clear`，
  其他命令仍只接受侧边栏（[background](../../apps/extension/entrypoints/background.ts) 的 `accepts`，按 origin 加 pathname 核对，
  忽略 hash）。

## 验证

- `pnpm --dir apps/extension exec vitest run src/options`：[规则](../../apps/extension/src/options/rules.test.ts)与
  [页面](../../apps/extension/src/options/OptionsApp.test.tsx)（草稿与保存条、立即生效的选择与推理强度、三个并发测试、
  重新获取的比较规则、删除服务商后的清理、额外请求体校验、新服务商的保存条件、采用检测结果、外部变化、删除所有对话）。
- `pnpm test:e2e` 的 [settings.spec.ts](../../apps/extension/e2e/settings.spec.ts)：生产构建里保存服务商与 key、不再显示 key、
  不发请求；齿轮打开设置页，已打开时切过去；测试构建里对本地假服务商检测、获取、测试、保存，回到侧边栏用它回答。
