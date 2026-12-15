# 社区 PR：哪些不检视就关闭、怎么署名、谁被拦下

sidesloth 通过 agent 合并社区 PR。两件事防止这件事把项目拖垮：可能伤害用户的 PR 在检视
它做了什么之前就被拦下；总是送来检视成本高于收益的工作的作者会被停止。

浏览器扩展运行在用户已登录的浏览器里，能读到用户所有已登录站点的页面。一个恶意改动的
后果比普通应用更重，所以下面的"先查伤害"一条都不能省。

## 先查伤害

运行 PR 之前，先读 diff，找任何超出它声明目标的东西。命中任何一条，检视停下，等 owner 看过：

- 改了 `.github/`（workflow、action、权限、secret）、发布或打包脚本、`.githooks/`、`.agents/`。
- 改了 manifest 的权限、host 权限、`externally_connectable`、`web_accessible_resources`、
  CSP，或新增了 content script 的匹配范围。
- 新增了网络地址、上传、遥测，或把 key、cookie、页面内容、存储数据发到以前不去的地方。
- 读取或导出 `chrome.storage`、IndexedDB、cookie、历史记录、书签中目标不需要的数据。
- 新增依赖、安装脚本、二进制、压缩或编码过的代码块，或运行时由字符串构造的代码
  （`eval`、`new Function`、`chrome.userScripts` 的新用法）。
- 削弱确认门槛、动作白名单、脱敏或站点禁止列表。
- 新增中转、代理、返利地址，或 owner 移除过的服务商。

在检视里写明是哪一行让检视停下。owner 放行之前，不在有真实账号登录的浏览器 profile 里
加载这个 PR 的构建。

## 不完整检视就关闭

写一句简短理由关闭，不运行：

- 改动 owner 已经定下的决定（见[代码规范](code-standards.md)的"不推翻有意的决定"和
  [v1 设计 §1](plans/2026-12-16-v1-design.md#1-owner-已定决策)），例如加入 `debugger` 权限、
  加后端或计费。
- 重新提交一个因想法本身被关闭的 PR，且没有回应关闭理由的新内容。
- 几秒内连续打开的几个几乎相同的 PR。

## 署名

- 基于报告人或贡献者的补丁、分支或代码做出的修复，带上
  `Co-authored-by: <login> <email>`，无论原样移植还是重写。用了他们的测试夹具、请求体、
  错误文本或根因分析，也一样。不知道邮箱时用 GitHub noreply 地址
  `<id>+<login>@users.noreply.github.com`（`gh api users/<login> --jq .id`）。
- 正文里的致谢代替不了 trailer。推送前确认
  `git log -1 --format='%(trailers:key=Co-authored-by)'` 列出了他们。
- 已推送的提交漏了 trailer 不改写历史；之后的提交写明补的是哪个提交，并带上 trailer。
- 只报告了问题的人在正文里写 `#<n>, <login>`，不加 trailer。

## 拦下一个作者

满足任意一条，就提议把作者加入拦截名单：

1. 有 3 个或更多 PR 被维护者以低价值关闭（错误、未测试、无关、机器生成的填充），且合并率
   低于 30%。
2. 被明确拒绝后又重新提交同一个 PR 两次。
3. 有欺骗行为：把超出目标的改动藏起来、伪造测试或验证，或故意做了"先查伤害"里的任何一条。
4. 一分钟内机器式地批量开 PR，且属于第 1 条的低价值。
5. 被告知不行之后，又加回被移除的服务商、中转或广告。

agent 只提议：把证据（PR 编号、日期、哪里有问题）写给 owner，由 owner 决定。被拦下的作者
的新 PR 和 issue 用这句话关闭："Thanks — this account's contributions aren't accepted in
this repository." 不再争论。

## 名单

拦截：暂无。

### 加严检视

暂无。

### 观察

暂无。
