# sidesloth

[English](README.md)

开源的浏览器侧边栏 agent 扩展（Chrome / Edge，Manifest V3）。它在你自己已登录的浏览器里
工作：网页总结与问答、视频字幕总结（YouTube、B 站）、数据提取整理、网页与 API 调研、
表单与聊天自动化——任何提交或发送都先经你确认。

- **自带 key（BYOK）。** 无后端、无账号、无遥测，key 只留在你的浏览器里。
- **快和省优先。** 打开面板或发起任务之前不注入、不轮询。CI 检查体积，启动与输入延迟门槛在 M0 后续阶段接入。

## 状态

[M0](docs/plans/2026-12-16-m0-code-structure.md) 实施中。开发构建提供侧边栏和本地输入框，
还不能向模型发送问题。使用 Node 24 和 pnpm 10.33.2，依次运行 `pnpm install --frozen-lockfile`、
`pnpm check`、`pnpm test` 和 `pnpm build`。用 Chrome 或 Edge 116+ 的全新配置打开扩展管理页，
启用开发者模式，在 `apps/extension/.output` 中加载一份已解压的扩展。用不同配置分别测试
`chrome-mv3`（B，点图标临时授权）和 `chrome-mv3-tabs`（A，另可显示网址并按站点授权）。
详见[授权实测清单](docs/subsystems/page-reading.md#验证)。
构建后运行 `pnpm size`。首次安装测试浏览器用 `pnpm exec playwright install --no-shell chromium`，
然后运行 `pnpm test:e2e`。

## 参与开发

编码 agent 和人都从 [AGENTS.md](AGENTS.md) 与 [docs/workflow.md](docs/workflow.md) 开始。

## 许可证

[Apache-2.0](LICENSE)
