# 侧边栏

工具栏图标打开 Solid 侧边栏。输入框只接受本地输入，暂时不能提交。

## 事实来源

[WXT 配置](../../apps/extension/wxt.config.ts) 声明 MV3 的权限和无弹窗的 `action`。
[入口](../../apps/extension/entrypoints/sidepanel/index.html) 生成 `sidepanel.html` 和 manifest 的 `side_panel`。
[msg](../../apps/extension/src/ui/i18n.ts) 按浏览器语言读取 en 或 zh_CN，键来自英文词典。

## 运行路径

[background](../../apps/extension/entrypoints/background.ts) 安装时关闭图标自动切换面板的行为。
`action.onClicked` 直接用被点击的 `tab.id` 调 `sidePanel.open`，在此之前没有异步等待，保留用户手势。
打开后发送带 `windowId` 的 `targetChanged`。首次打开时接收方可能还没挂载。
面板挂载时主动[查询本窗口的活动页与权限](page-reading.md)，无需依赖首次消息。

## 状态与生命周期

[main](../../apps/extension/entrypoints/sidepanel/main.tsx) 挂载
[App](../../apps/extension/src/ui/App.tsx)，输入框可用时记录 `sidesloth:input-ready`。
输入随面板销毁，不存储、不外发。后台不保活，不保存任务状态。

## 约束

使用 Solid 1.x，UI 框架只进面板。无常驻页面脚本、轮询、远程资源或模型请求。

## 失败与兼容

最低 Chrome / Edge 116。缺少 `tab.id` 时跳过打开。新面板尚未监听时，后台无需等待回复。

## 验证

`pnpm check` 生成 WXT 类型并检查代码。`pnpm test` 覆盖双语键和点击的同步调用。
`pnpm build` 后按[加载步骤](../../README.zh-CN.md#状态)安装，固定图标并点击，检查面板能输入。

`pnpm size` 使用[预算](../../.size-limit.json)和[首屏文件列表](../../.size-limit.mjs)，
从侧栏 HTML 收集脚本、预加载模块和递归静态依赖，去重后累计每个文件的 gzip 大小。
按十进制 KB 计算，size-limit 允许等于上限，因此首屏上限为 199999 字节，`highlight.js` 为 29999 字节。
`reader.js` 上限 16 kB（2026-12-17 实测 14.23 kB 加 10%）。其他懒加载块分别报数。
