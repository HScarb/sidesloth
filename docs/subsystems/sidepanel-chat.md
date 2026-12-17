# 侧边栏

工具栏图标打开 Solid 侧边栏。右上角切换到设置页配置模型服务商。输入框只接受本地输入，暂时不能提交。

## 事实来源

[WXT 配置](../../apps/extension/wxt.config.ts) 声明 MV3 的权限和无弹窗的 `action`。
[入口](../../apps/extension/entrypoints/sidepanel/index.html) 生成 `sidepanel.html` 和 manifest 的 `side_panel`。
[msg](../../apps/extension/src/ui/i18n.ts) 按浏览器语言读取 en 或 zh_CN，键来自英文词典。

## 运行路径

[background](../../apps/extension/entrypoints/background.ts) 安装时关闭图标自动切换面板的行为。
`action.onClicked` 直接用被点击的 `tab.id` 调 `sidePanel.open`，在此之前没有异步等待，保留用户手势。
打开后发送带 `windowId` 的 `targetChanged`。首次打开时接收方可能还没挂载。
面板挂载时主动[查询本窗口的活动页与权限](page-reading.md)，无需依赖首次消息。

## 设置

[SettingsView](../../apps/extension/src/ui/SettingsView.tsx) 懒加载，读写只经 [settings](../../apps/extension/src/platform/settings.ts)：
`chrome.storage.local` 的 `settings` 键，`{ version: 1, provider }`，用 zod 校验。没有存过是"未配置"，读失败或校验失败是
`unreadable`，界面提示且不当成未配置。保存时先在点击里调用 `permissions.request`（服务商 origin 加 `/*`），
同时保存设置，不等授权弹窗返回。接口地址换了 origin 而 key 栏仍是旧 key 时，旧 key 被清掉并提示重新填写。
key 栏从不回填已存的 key，留空表示不改。"测试连接"经 [guarded-fetch](../../apps/extension/src/platform/guarded-fetch.ts)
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

使用 Solid 1.x，UI 框架只进面板。无常驻页面脚本、轮询、远程资源或模型请求。

## 失败与兼容

最低 Chrome / Edge 116。缺少 `tab.id` 时跳过打开。新面板尚未监听时，后台无需等待回复。

## 验证

`pnpm check` 生成 WXT 类型并检查代码。`pnpm test` 覆盖双语键和点击的同步调用，以及设置的读写、换 origin 清 key、读失败为 unreadable、guarded-fetch 的放行与拦截。
[settings.spec.ts](../../apps/extension/e2e/settings.spec.ts) 保存后重开面板，key 不回到页面，未授权时测试连接不发出任何请求，换 origin 清 key。
Playwright 不能应答浏览器的权限弹窗，已授权服务商的路径只在单测里覆盖。
`pnpm build` 后按[加载步骤](../../README.zh-CN.md#状态)安装，固定图标并点击，检查面板能输入。

`pnpm size` 使用[预算](../../.size-limit.json)和[首屏文件列表](../../.size-limit.mjs)，
从侧栏 HTML 收集脚本、预加载模块和递归静态依赖，去重后累计每个文件的 gzip 大小。
按十进制 KB 计算，size-limit 允许等于上限，因此首屏上限为 199999 字节，`highlight.js` 为 29999 字节。
`reader.js` 上限 16 kB（2026-12-17 实测 14.23 kB 加 10%）。其他懒加载块分别报数。
