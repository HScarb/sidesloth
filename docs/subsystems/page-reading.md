# 页面读取

侧边栏显示本窗口活动页的标题、网址和读取状态。当前探针只读标题，不提取正文。

## 事实来源

浏览器决定能看到的标签页字段和能否注入。
[extensionConfig](../../apps/extension/wxt.config.ts) 产生两份供比较的生产包，区别仅为 A 增加 `tabs`。
[createChromePageAccess](../../apps/extension/src/platform/page-access.ts) 以 manifest 判断能否申请站点权限。

## 运行路径

- [App](../../apps/extension/src/ui/App.tsx) 订阅 `onTargetChange` 后立即查询 `currentWindow` 的活动页。
  切页、页面导航、权限增减和[后台](../../apps/extension/entrypoints/background.ts)发来的同窗口图标消息都会触发重查。
- `access` 不弹窗。URL 不可见时引导点工具栏图标。URL 可见时过滤非 HTTP(S) 页和扩展商店，
  通过 [reader](../../apps/extension/entrypoints/reader.ts) 的标题和 `documentId` 确认可读。
  `tabs` 只能让 URL 可见。工具栏授予的 `activeTab` 可以注入，即使 `permissions.contains` 查询主机权限返回 `false`。
- A 显示“授权此站点”。`requestAccess` 在点击中直接调用 `permissions.request`，只请求当前 `origin` 加 `/*`，
  同意后再验证读取。B 不申请读页主机权限。两者都可点工具栏图标临时授权。

## 状态与生命周期

`current()` 在查询未完成或失败时返回 `null`。`checking` 后显示 `granted`、`needs-grant`、`denied` 或
`unsupported`。查询和授权分别校验运行号，切页或销毁时丢弃迟到结果，`onCleanup` 撤销监听。
无常驻注入。`reader.js` 不留页面数据。[highlight](../../apps/extension/entrypoints/highlight.ts) 仅供实测，
用隔离环境里的标记保证每份文档只装一个监听器，只答本扩展侧栏发来的合法 `ping`，页面销毁时释放。

## 约束

不保存 URL、标题或输入，不对外发送。后台每次启动尝试将 `storage.local` 限制在 `TRUSTED_CONTEXTS`。
注入脚本不导入设置、存储和 UI。两种构建都无默认主机权限。

## 失败与兼容

`setAccessLevel` 缺失或拒绝时不阻断打开，注入脚本仍受导入限制。隐藏 URL 时无法识别受限页，
只提示点图标。注入失败不能据此宣称可读。尚未检测所有浏览器内置查看器。

## 验证

`pnpm test` 覆盖授权范围、拒绝与迟到查询。`pnpm build` 在 `apps/extension/.output/` 生成两份包。
[verifyDist](../../scripts/verify-dist.ts) 逐包核对[四类权限快照](../../apps/extension/manifest.permissions.json)，
拒绝常驻脚本、必选主机权限、公开资源和 `debugger`。它扫描打包后的脚本、页面、样式和 JSON，
拦截动态执行、远程脚本地址与网关地址。当前没有例外。字符串扫描无法证明运行时请求的去向。
Chromium 程序触发动作与真实鼠标点击分开记录。普通标签页打开 `sidepanel.html` 会改变活动页，
仅适合检查界面。`runtime.getContexts` 中的 `SIDE_PANEL` 用来确认真实上下文。

首次运行 `pnpm exec playwright install --no-shell chromium`。构建后运行 `pnpm test:e2e`。
[fixtures](../../apps/extension/e2e/fixtures.ts) 为每个测试新建临时配置，通过路由在本机返回测试页面，
拦截未知请求，记录请求列表并关闭上下文。调试开关只传给测试 Chromium，扩展没有 `debugger` 权限。
[panel.spec.ts](../../apps/extension/e2e/panel.spec.ts) 在独立窗口打开辅助标签页，检查输入和打点。
另用 `sidePanel.open` 测无授权状态，用 CDP `Extensions.triggerAction` 触发扩展动作并观察真实侧栏，
验证换页、重复触发、双窗口和注入结果。原生图标点击与授权弹窗仍按下列清单检查。

### owner 手动清单（尚未执行）

用 Chrome 和 Edge 分别测试 `chrome-mv3-tabs`（A）和 `chrome-mv3`（B）。每轮用全新的浏览器配置，
只加载一个包并固定图标。记录版本、系统、方案、实际提示与偏差。有条件时另测 116。

1. 打开两个不同站点的普通网页，记为甲、乙。回到甲，从浏览器侧栏菜单选择 sidesloth。
   若菜单没有入口则注明。预期均不可读，A 显示网址与授权按钮，B 引导点击工具栏图标。
2. 关闭面板，在甲真实点击工具栏图标。预期打开面板并显示甲可读。再点两次，面板保持打开，
   不应切成不可读。在扩展管理页打开 SW 控制台，执行
   `await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})`，预期有一个面板。
3. 保持面板打开，切至乙。A 应显示乙的网址和站点按钮。先拒绝请求，预期仍不可读，
   再允许，预期可读，另一个同站点标签页也可读，其他站点不受影响。撤销站点权限，预期恢复无权限。
   B 不显示甲的标题或站点按钮，真实点击图标后才可读乙。
4. 第二个窗口打开第三个站点，点击其工具栏图标。重复查询 `getContexts`，预期有两个面板。
   在第一个窗口切页、重载、点图标，第二个窗口标题和权限不变。关闭两个面板后预期面板数为零。
5. 记录首次点击时的打开体验和面板控制台 `performance.getEntriesByName("sidesloth:input-ready")[0]?.startTime`。
   该值从面板导航开始计时，不含点击至导航之间的时间。另记站点授权弹窗用语和扩展管理页的权限说明。
   加载已解压扩展不一定出现商店安装警告，不据此推断商店提示。
