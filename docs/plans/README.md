# 计划

计划记录**还没实现**或**正在实现**的设计与决策：要做什么、为什么、owner 定了什么。
已实现的当前行为写在[子系统参考](../subsystems/README.md)里，不写在这里。

| 计划 | 状态 | 日期 |
| --- | --- | --- |
| [sidesloth v1 整体设计](2026-12-16-v1-design.md) | accepted | 2026-12-16 |
| [M0 代码结构与实施计划](2026-12-16-m0-code-structure.md) | in-progress | 2026-12-16 |
| [M1 前的技术栈调整](2026-12-20-stack-review.md) | done | 2026-12-20 |
| [M0 真实模型评测与 §5 的四个问题](2026-12-20-m0-eval-and-fixes.md) | done | 2026-12-20 |
| [后台执行、历史对话与 Agent 模式](2026-12-21-background-agent-runtime.md) | in-progress | 2026-12-21 |
| [多个模型服务商、设置页与侧边栏模型菜单](2026-12-21-multi-provider-settings.md) | in-progress | 2026-12-21 |
| [展示 Agent 的动作：思考、过程与工作时长](2026-12-21-agent-activity-display.md) | in-progress | 2026-12-21 |
| [安装时的站点访问权限与多标签页引用](2026-12-21-tab-references.md) | in-progress | 2026-12-21 |
| [YouTube 与 B 站的视频总结框](2026-12-22-video-captions.md) | in-progress | 2026-12-22 |
| [偏好设置：语言、外观与系统提示词](2026-12-22-preferences.md) | in-progress | 2026-12-22 |
| [省 token：让发过的内容按缓存价计费](2026-12-22-prompt-cache.md) | in-progress | 2026-12-22 |
| [选中文字提问](2026-12-22-selection-excerpts.md) | in-progress | 2026-12-22 |
| [加号菜单：网页、截图与文件](2026-12-22-composer-attachments.md) | in-progress | 2026-12-22 |
| [Agent 操作网页（M2）](2026-12-22-page-actions.md) | in-progress | 2026-12-22 |
| [API 请求录制：手动操作与 Agent 调研](2026-12-26-api-recording.md) | in-progress | 2026-12-26 |
| [从 API 录制按钮引用 DevTools Network 请求](2026-12-27-devtools-network.md) | in-progress | 2026-12-27 |
| [日常体验：视频总结高度、带入追问、上下文建议和首次连接](2026-12-27-daily-ux.md) | in-progress | 2026-12-27 |
| [右键网页双语翻译与翻译模型](2026-12-27-page-translation.md) | in-progress | 2026-12-27 |
| [在对话中提取、预览和引用网页 Markdown](2026-12-27-markdown-preview.md) | in-progress | 2026-12-27 |
| [网页翻译：导航、按钮、标签和链接卡片](2026-12-29-translation-coverage.md) | in-progress | 2026-12-29 |
| [通用网页视频总结：有可读字幕时才显示侧栏按钮](2026-12-30-generic-video.md) | draft | 2026-12-30 |

## 什么时候写计划

- 新功能、跨多个包的改动、新的子系统：先写计划，owner 同意（状态改为 `accepted`）后再实现。
- 跨包的快速修复也优先先写计划，一页的小计划就够：写清楚动了哪些包之间的什么、为什么不能
  只改一个包。只有同时满足下面两条，才可以不写计划、只写 PR 描述：不改任何跨包契约（消息
  协议、存储结构、导出的接口与类型），并且 PR 描述里写明为什么不需要计划。检视者不同意时，
  先补计划再合并。
- 实现要偏离一个 `accepted` 的计划：先改计划，在变更记录里写明改了什么、为什么、谁同意的，
  再改代码。
- 只在一个包内的 bug 修复、局部重构、不改契约的小改动：不需要计划，PR 描述就够了。

## 文件名

`YYYY-MM-DD-<slug>.md`：日期是计划首次提交的日期，slug 是小写英文、用连字符连接，说明
主题（例如 `2026-12-16-v1-design.md`、`2027-01-10-har-import.md`）。日期前缀让目录按时间
排序；文件名定下后不改，被取代的计划也不删。

## 头部元数据

每个计划以 YAML front matter 开头：

```yaml
---
title: <标题>
status: draft          # draft | accepted | in-progress | done | superseded | rejected
date: YYYY-MM-DD       # 首次提交日期
updated: YYYY-MM-DD    # 最近一次实质修改的日期
owner: <决策人>
authors: [<作者>]
decided: YYYY-MM-DD    # owner 同意的日期，draft 时留空
supersedes: <被它取代的计划文件名，或 none>
superseded-by: <取代它的计划文件名，或 none>
---
```

状态的含义：

| 状态 | 含义 |
| --- | --- |
| `draft` | 草案，可以随意改，不能据此实现 |
| `accepted` | owner 已同意，是实现的基线；改动要走变更记录 |
| `in-progress` | 正在实现；对应的里程碑或 PR 写在变更记录里 |
| `done` | 已实现；当前行为已写进子系统参考，计划里链接到它们 |
| `superseded` | 被另一个计划取代，`superseded-by` 指向它 |
| `rejected` | 被否决，正文保留理由 |

## 章节结构

```markdown
# <标题>

> 一段话：来源、范围，以及"实现中如需偏离，先更新本文"。

## 0. 定位            背景、要解决的问题、目标用户
## 1. 已定决策        owner 已经定下的事，表格：项 | 决定
## 2. 范围            这一版做什么、以后做什么、明确不做什么
## 3. 设计            架构、模块、数据流（可用 Mermaid）
## ...                安全、性能、技术选型、评测等按需增加
## N. 路线图          阶段 | 内容 | 完成标准
## 参考
## 未决问题          还没定的事，出处，谁来定
## 变更记录          日期 | 改了什么 | 谁同意
```

小计划可以合并或省略章节，但"已定决策""范围""变更记录"三节不能省。

## 写作规则

- 决策写成可以检查的句子："只做 BYOK，无后端"，而不是"倾向于不做后端"。
- 引用的外部数字写明来源和条件，没实测的标注"目标，尚未实测"。
- Mermaid 图的节点标签文字里不出现花括号、分号或圆括号（形状语法如 `[( )]` 本身除外），用空格或短横线分隔。
- 计划之间互相链接用相对路径；计划链接到子系统参考，参考不反向依赖计划。
