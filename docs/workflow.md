# 开发工作流

从一个想法到合并进 `main` 的每一步。规则的细节在各自的文档里，本页只给顺序和入口。

```mermaid
flowchart LR
  A[读 AGENTS.md 和 LESSONS] --> B[需要计划吗]
  B -- 新功能 跨包 偏离设计 --> C[写或改 docs/plans]
  C --> D[owner 同意 状态 accepted]
  B -- 修 bug 小改动 --> E
  D --> E[自己的 worktree 和分支]
  E --> F[先写失败的测试 再实现]
  F --> G[跑验收检查 写记录]
  G --> H[提交 一提交一目标]
  H --> I[开 PR 填模板]
  I --> J[检视者 跑起来 故意弄坏]
  J -- 有问题 --> F
  J -- 通过 --> K[按检视过的 head 合并]
  K --> L[同步文档 计划状态]
  L --> M[里程碑复盘 写 LESSONS]
```

## 角色

| 角色 | 做什么 |
| --- | --- |
| owner | 定计划、同意偏离计划、同意权限与门槛变化、放行被"先查伤害"拦下的 PR、明确授权 GitHub 发版、按需手动上架商店 |
| 编码 agent | 按计划实现，跑验收检查，在提交正文和 PR 里留记录 |
| 检视 agent | 不是写这个改动的那个会话。拉取、跑起来、故意弄坏、核对来源，写检视记录后合并 |

同一个会话不检视自己的 PR。

## 0. 开工前

按 [AGENTS.md](../AGENTS.md) 的"开工前读"读一遍。新环境先跑 `.agents/setup`（幂等），
它会把 git hooks 指向 `.githooks/`；已有环境跑 `.agents/resume` 确认工具链。手动 clone 的
仓库执行一次：

```sh
git config core.hooksPath .githooks
```

## 1. 计划

需要计划的情形和计划的格式见 [docs/plans](plans/README.md)。计划是 `accepted` 之前不开始
实现。开工时把计划状态改为 `in-progress`，并在变更记录里写上分支名；这个改动随第一个 PR
提交。实现中发现计划不对，停下来改计划，在变更记录里写明并取得 owner 同意。

## 2. 工作区和分支

- 一个任务一个 worktree，从最新的 `origin/main` 开：
  `git fetch && git worktree add ../sidesloth-<slug> -b <area>/<slug> origin/main`。
- 分支名 `<area>/<slug>`，area 与提交标题的区域一致（例如 `sidepanel/stream-late-chunks`、
  `docs/init`）。
- 不在别人的 worktree 里切分支、提交或清理。所有改动走 PR，不直接推送 `main`，
  唯一例外是[授权发版时的纯版本提交](code-standards.md#发布)。

## 3. 实现

- 修 issue 先按[议题与报告](code-standards.md#议题与报告)审议题、用原场景复现，再写补丁。
- 按[代码规范](code-standards.md)写。修 bug 先写一条在旧代码上失败的测试。
- 改了子系统契约，同一个 PR 里更新[子系统参考](subsystems/README.md)。
- 新增依赖、权限、网络目的地、触及性能门槛时，按代码规范对应章节在 PR 里说明。

## 4. 验证

跑[验收标准](code-standards.md#验收标准)里的每一项。跑完再写记录：跑了什么命令、在哪个
提交上、输出了什么；没跑的写"未运行"和原因。

验收前和写记录时都跑一次 `git status --porcelain`。输出不为空，说明跑检查的代码不等于提交
里的代码：先把每个未提交的文件处理掉（提交、stash 并记下名字、挪出工作区，或有意丢弃），
在记录里写明它们去了哪里，再在干净的工作区上跑检查。

## 5. 提交

格式见[提交](code-standards.md#提交)。`.githooks/commit-msg` 检查标题格式和正文非空。
提交后 `git show --stat HEAD` 只应列出你的文件。

## 6. PR

用 `.github/pull_request_template.md` 的结构：目标、每个受影响子系统的语义变化、验证记录、
没跑的检查、需要 owner 决定的事。PR 只做它的目标。

## 7. 检视与合并

检视者按[检视 PR](code-standards.md#检视-pr)和[子系统参考的检视步骤](subsystems/README.md#检视一个改动)
做，社区 PR 先按[贡献者](contributors.md)查伤害。通过后在 PR 上写下检视记录：base、远端
PR 头、本地实测的提交和代码树分开记，各自跑了什么、完整日志在哪里（见
[验收标准](code-standards.md#验收标准)末尾）。合并时匹配远端 PR 头：
`gh pr merge <n> --rebase --match-head-commit <记录的 PR 头>`；任何一个版本有变动，先重新验证。

## 8. 合并之后

- 计划状态：全部完成改为 `done` 并链接到子系统参考（开工时已改为 `in-progress`，见第 1 步）。
- owner 明确要求发版后，agent 按[发版流程](release.md)完成 GitHub 发布与核验，不再二次确认。
  “准备发版”不授权发布；商店另由 owner 按需手动提交。
- issue 在原场景里确认修复后才关闭（见[议题与报告](code-standards.md#议题与报告)）。
- 每个里程碑结束（以及合并量多的日子），检视者复盘这段时间合并的提交，写进
  [LESSONS.md](../LESSONS.md)；在 3 个不同日子出现的教训移进代码规范，能自动检查的补检查。

## 交接

工作在任何一步中断、换人或换会话时，写一份交接说明：有 PR 时写成 PR 评论，没有 PR 时写在
任务的说明里。必须包含：

- 分支名，以及工作区路径（如果接手方在同一台机器上）；
- 最新提交号，是否已推送；rebase 基于的 `origin/main` 提交号；
- 做过的检查：命令、在哪个提交上、结果、完整日志在哪里；没做的检查；
- 阻塞点：卡在哪里、等谁、需要 owner 决定什么；
- 下一步：接手的人第一件要做的事；
- 工作区状态：`git status --porcelain` 的输出。不为空时，逐个写明未提交的内容去了哪里：
  提交进了哪个提交、放进了哪个 stash（名字）、挪到了哪个路径，或者有意丢弃及原因。不留
  说不清来历的改动。

接手的人先核对分支头与交接说明里的提交号一致，并在工作区里跑一次 `git status --porcelain`
与说明对照；有任何一项对不上，先问清楚，再继续。
