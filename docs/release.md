# 发版流程

owner 明确要求“发版”或“发布到 GitHub”，即授权 agent 完成**这一次** GitHub 正式发布：
按需升版、提交并推送、打 tag、跟进构建、写说明、公开和核验。门槛通过就继续，不再逐步请示。
“准备发版”只做检查、按需在本地准备版本和说明，报告阻塞项；不提交、不推送、不打 tag、
不公开。商店始终由 owner 按需手动提交。

## 版本与命令

版本只改 `apps/extension/package.json` 的 `version`，WXT 据此生成 manifest。首发前一直用
`1.0.0`，首次直接发 `v1.0.0`，不升版、不做空提交。不用 `0.x`、预发布版本或 GitHub
Pre-release。后续默认在上次正式版上升 `patch`；owner 可指定 `minor`、`major` 或更高的
`X.Y.Z`。例如 `1.0.0` 后默认 `1.0.1`，指定 `minor` 则为 `1.1.0`。日常 PR 不升版。

在自己的干净 worktree、仓库根目录运行。需要 Node.js 24、pnpm、Git、已登录目标仓库账号的
`gh`（`gh auth status`）和提供 ZIP 标准库的 Python 3（`python`）。方括号表示可选参数。

```text
pnpm release:check [patch|minor|major|X.Y.Z]
pnpm release:prepare [patch|minor|major|X.Y.Z]
pnpm release:verify vX.Y.Z [--draft]
```

- `pnpm zip` 需要 Python 3。它执行 WXT 生产构建、产物扫描和 ZIP 逐文件比对，在 `apps/extension/.output/` 生成 `sidesloth-X.Y.Z.zip` 和 `SHA256SUMS`。PR 与发布工作流均对这次构建跑体积、E2E 和性能检查，不在检查后重新构建。
- `check` 检查最新 `origin/main`、CI、版本和 tag 等，输出建议版本；不改版本。
- `prepare` 以同样参数重新检查，只在需要时修改版本，不提交。不要在已改版本的工作区重复运行。
- `verify` 下载远端发布资产并核验。草稿用 `--draft`；正式版去掉该参数，还要通过 Latest 检查。

脚本不代替 agent 推送、公开、撰写说明或核对验收记录。

## 发布前

1. `git fetch origin main --tags`，核对 `origin` 与 `gh` 指向同一仓库，`HEAD` 等于
   `origin/main`。查远端 tag、草稿、正式版和进行中的 Release 工作流。同一时间只由一个人或
   agent 发版；有未完成的发布先按下文恢复，不抢占版本。运行 `release:check`，记录基线 SHA 和建议版本。
2. 核对上次正式 tag 到该 SHA 的提交、PR、未关闭问题和[验收记录](code-standards.md#验收标准)。
   首发按当前实际交付范围逐项核对，包括 [M0](plans/2026-12-16-m0-code-structure.md) 的
   Chrome / Edge 干净配置[真实点击清单](subsystems/page-reading.md)、真实模型评测及已知失败。
   缺必要实测证据先补，不拿自动化代替真实点击。商店未公开安装单列为 owner 待办，不阻塞
   GitHub 发布，也不据此把 M0 标成全部验收通过。
3. 逐项列出未验收功能、已知问题、影响和缓解办法。安全、隐私、权限、数据丢失、核心流程回归、
   性能或体积超标等阻塞风险未解决，或风险无法判断时停下报告；非阻塞限制写进发布说明。
   发版授权不豁免验收，也不授权改权限、放宽门槛或夹带修复。
4. 运行 `release:prepare`，核对版本和 diff。准备任务到此为止，交付本地改动、说明草稿和检查结果。

## 执行与核验

1. 如需升版，只暂存扩展的 `package.json`，核对暂存区只有 `version` 一处变化。按
   [提交规范](code-standards.md#提交)单独提交，复查提交及父提交。重新 fetch，确认基线未变，
   `git push origin HEAD:main` 快进推送。这是唯一不走 PR 的例外；首发跳过此步。
2. 等候目标 SHA 自己的 `main` CI 全部通过，不能借用升版前的绿灯。再次 fetch 主线和 tag，
   核对远端主线头仍是目标 SHA、版本与预期一致、版本号没有 tag 或 Release、该提交没有发布 tag。
   对这个 SHA 创建带注释的 `vX.Y.Z`，只推该 tag（`git push origin refs/tags/vX.Y.Z`）。
3. 确认远端 tag 解引用后是目标 SHA，跟进对应的 [Release 工作流](../.github/workflows/release.yml)
   到成功。它从 tag 构建并创建草稿。运行 `pnpm release:verify vX.Y.Z --draft`，确认下载的
   `sidesloth-X.Y.Z.zip` 与 `SHA256SUMS` 一致、包内 manifest 版本正确，核对权限和安装内容。
4. agent 在草稿中先写英文，再写中文，两份说明内容一致。首版介绍实际可用功能，后续概括相对上版的
   用户可见变化、修复和升级注意事项；附安装与校验方法、权限或隐私变化、已知限制、验证结果及
   相关 PR 或比较链接。不直接粘贴提交日志，不维护 `CHANGELOG`。
5. 公开前再核对 tag、草稿、附件、说明和上次正式版，确认未被并发修改。用
   `gh release edit vX.Y.Z --draft=false --prerelease=false --latest` 公开。执行
   `pnpm release:verify vX.Y.Z`，复查公开页面、双语说明及下载链接。向 owner 回报 Release URL、
   tag、SHA、CI 与构建链接、ZIP 摘要、核验结果、已知风险和未运行项。

## 中断与恢复

- 推送被拒、网络超时或主线前进时，先查远端实际状态，不强推、不盲重试。尚未推送升版提交时，
  从新主线重做检查；有并发发布或范围超出授权时停下协调。
- 升版已进主线但未打 tag：从交接记录核对原版本和原 SHA，**不要再次升版**。若仍是主线头，
  从等该 SHA 的 CI 继续；主线已移动则停下报告，不擅自改打新提交。
- tag 已推送：核对其 SHA 和工作流。临时故障可重跑原工作流；已有完整草稿就从草稿核验继续。
  tag 指向异常、附件不全或摘要不符时停止公开，保留日志和现场，不删除、移动 tag 或覆盖资产。
- 已公开但核验失败：报告实际公开状态和影响，不能宣称成功或重复发布。产物有误走修复 PR 和
  新版本，不换包。交接时留下版本、SHA、链接、失败步骤和下一步。

## 商店

owner 如需上架 Chrome Web Store 或 Edge Add-ons，使用同一份已核验的 GitHub ZIP，不重新构建。
填报文案、权限理由、数据用途和图片见[上架材料](store-listing.md)。
提交前在 Chrome 和 Edge 各做真实使用冒烟，记录在发布说明里；对照 manifest 和
[隐私说明](privacy.md)核对权限、数据用途及商店填报。首发前请 owner 复核[银行和支付站点名单](plans/2026-12-22-page-actions.md)，并按 M0 清单验证未公开安装。若商店已接收 `1.0.0` 后必须改包，先停下核对商店版本限制，不能用新包覆盖已发布的 `1.0.0`。

分别记录两家商店的提交、审核和可安装版本；GitHub 发布不等于商店已上线。上线后从商店实际安装并冒烟，后续版本还要验证从上一版升级后服务商设置、对话历史和站点权限是否符合预期。单个商店拒审时单独跟进；只改材料不换包，代码修复发新版本。
