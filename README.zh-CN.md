# sidesloth

[English](README.md)

开源的浏览器侧边栏 agent 扩展（Chrome / Edge，Manifest V3）。它在你自己已登录的浏览器里
工作：网页总结与问答、视频字幕总结（YouTube、B 站）、数据提取整理、网页与 API 调研、
表单与聊天自动化——任何提交或发送都先经你确认。

- **自带 key（BYOK）。** 无后端、无账号、无遥测，key 只留在你的浏览器里。
- **快和省优先。** 打开面板或发起任务之前不注入、不轮询；CI 卡住启动、输入延迟和体积门槛。

## 状态

M0 之前：仓库里只有设计和开发工作流，还没有可安装的扩展。v1 设计见
[docs/plans/2026-12-16-v1-design.md](docs/plans/2026-12-16-v1-design.md)。

## 参与开发

编码 agent 和人都从 [AGENTS.md](AGENTS.md) 与 [docs/workflow.md](docs/workflow.md) 开始。

## 许可证

[Apache-2.0](LICENSE)
