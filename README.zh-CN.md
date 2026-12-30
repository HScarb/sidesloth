# sidesloth

[English](README.md)

开源的浏览器侧边栏 agent 扩展（Chrome / Edge，Manifest V3）。它在你自己已登录的浏览器里
工作：网页总结与问答、视频字幕总结（YouTube、B 站和按需开启的 X 帖子）、数据提取整理、网页与 API 调研、
表单与聊天自动化——任何提交或发送都先经你确认。

- **自带 key（BYOK）。** 无后端、无账号、无遥测。key 保存在本机，只发给你配置的模型服务商。
- **快和省优先。** 打开面板或发起任务之前不注入、不轮询。CI 对每个改动检查体积、启动、输入延迟和长任务。

## 状态

[M0](docs/plans/2026-12-16-m0-code-structure.md) 代码已完成，商店上架待办。侧边栏读当前页、列出章节并高亮；
在设置页添加自己的模型服务商（OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic Messages 或 Gemini）后，
可以总结此页或提问，回答带可点击回到原文的引用。

在网页空白处右键选 **双语翻译此页 / 显示原文**。不必打开侧栏；滚动时按段发送给你选择的模型，再点一次停止并恢复原文。
在「设置 → 模型服务」可单独选择翻译模型，展开「网页翻译设置」可改目标语言和同时翻译的批次数（默认 2）。

[正在开发](docs/plans/2026-12-21-background-agent-runtime.md)：跨页面的本地对话历史、关闭面板后继续生成回答、
可比较同一窗口中多个标签页、也能替你填表和操作网页的 Agent 模式。

使用 Node 24 和 pnpm 10.33.2，依次运行 `pnpm install --frozen-lockfile`、
`pnpm check`、`pnpm test` 和 `pnpm build`。用 Chrome 或 Edge 116+ 的全新配置打开扩展管理页，
启用开发者模式，加载已解压的 `apps/extension/.output/chrome-mv3`。详见[授权实测清单](docs/subsystems/page-reading.md#验证)。
构建后运行 `pnpm size`。首次安装测试浏览器用 `pnpm exec playwright install --no-shell chromium`，
然后运行 `pnpm test:e2e` 和 `pnpm bench`。`pnpm zip` 生成商店 zip；`pnpm eval` 跑网页问答评测
（设置 `SIDESLOTH_EVAL_BASE_URL`、`SIDESLOTH_EVAL_API_KEY`、`SIDESLOTH_EVAL_MODEL` 用真实模型）。
隐私说明见 [docs/privacy.md](docs/privacy.md)。

## 参与开发

编码 agent 和人都从 [AGENTS.md](AGENTS.md) 与 [docs/workflow.md](docs/workflow.md) 开始。

## 许可证

[Apache-2.0](LICENSE)
