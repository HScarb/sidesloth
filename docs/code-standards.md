# 代码规范

这些规则是检视者逐条检查的内容。PR 不满足某一条，检视意见会指明是哪一条。怎么描述和
检视对某个子系统的改动，见[子系统参考](subsystems/README.md)；从计划到合并的流程见
[开发工作流](workflow.md)。

规则表沿用 magpie 在大量 agent 合并中总结出的检视经验，换成了 sidesloth 的技术栈与约束。
sidesloth 自己的证据（提交、PR、日期）先记在 [LESSONS.md](../LESSONS.md)，一条教训在 3 个
不同的日子被发现后移进这里，并在对应行末尾补上证据。

标"M0 起"的检查由 M0 建立；在那之前写"未运行（M0 前不存在）"，不要省略。

## 议题与报告

| 规则 | 检视者看什么 |
| --- | --- |
| 先审议题，再出补丁。 | 写补丁之前先审 issue 本身：读完整个讨论到最后一条评论，确认问题成立、在范围内（不违背[计划](plans/README.md)里已定的决策）、没被报告人搁置、没有人已经在做；讨论里已有补丁的，先检视、移植它。PR 描述链接这个议题并写明审议的结论。 |
| 用原场景复现之后才能关单。 | 在报告人的场景里复现：同样的浏览器与版本、站点、模型服务商、功能入口和操作步骤。修复后在同一场景里确认问题不再出现，才关闭 issue。复现不了就写明试过什么，不按"已修复"关闭；用相似的样本代替原场景不算复现。 |
| 保留完整日志。 | 复现、测试、E2E、bench 的完整输出保存下来（CI artifact，或附在 PR / issue 上），验证记录引用它，而不是只贴结尾几行。日志里的 key、cookie 和个人信息先脱敏。截断的日志不算记录。 |

## 一个改动包含什么

| 规则 | 检视者看什么 |
| --- | --- |
| 改动只做目标需要的事。 | 每一处行为变化都有理由。无关的重构、额外功能、策略调整放进单独的 PR。 |
| 修复恰好覆盖它要覆盖的情形。 | 哪些情形变了，相邻的哪些保持不变。不同的错误不合并成一种处理。 |
| 改动在整条路径上成立。 | 从用户输入跟到最终结果：侧边栏 UI → service worker → content script → 页面 → 回传 → IndexedDB，以及 service worker 被终止后的续跑。一个函数对了不代表整个操作对了。 |
| 修复覆盖每一个同类。 | grep 同样的模式：每个站点适配器、每个 provider、每个动作工具、同形状的每个守卫，以及 Chrome 和 Edge。同一操作的其他分支、提到同一规则的其他提示文案，在同一个改动里一起修。 |
| 改动重新推导建立在它之上的一切。 | 改了消息协议、IndexedDB schema、存储键、分块规则、布局断点或异步步骤的时序，就找出每个调用方、已存数据和依赖旧含义的测试，并运行它们。改 IndexedDB schema 要有迁移和旧数据升级测试。仅本次上架前的[会话库 v1 → v2](plans/2026-12-21-background-agent-runtime.md#32-消息与会话)不迁移数据，仍须测试从有数据的 v1 升级时能删除旧表、正常读写新表。 |
| 读取、解析或哈希失败意味着"未知"。 | 永远不当成"空"、"无"或"相等"。保留之前读到的值；修共用的读取函数，不在旁边另写一个。守卫访问的列表（站点授权、禁止自动操作的站点）读不到时按最严格处理：当作未授权、当作禁止。测试要覆盖读取失败。 |
| 别的系统的值来自那个系统。 | Chrome / Edge 扩展 API 的行为以官方文档和实测为准；模型服务商的请求与流格式以其文档和真实响应为准；站点的 DOM、字幕接口以真实页面和真实响应为准。不要按字段名猜。 |
| sidesloth 的默认值不覆盖用户设置的值。 | 写一个设置之前，列出所有读取它的地方，并用"用户已设置"的情形测试。改设置的迁移要说明哪些用户自己设过，保留他们的值。 |
| 预算是用来达成的，不是用来上调的。 | 碰到[性能门槛](#性能门槛)或体积门槛的改动，先把东西挪出去（懒加载、拆到 Worker、删掉被替代的代码）。放宽门槛需要 owner 在计划文档里同意并记录，理由写在提交正文里，不写在门槛配置的注释里。 |
| 热路径上的工作按它的频率计成本。 | 每次 DOM 变化、每个流式 token、每次按键、每次消息往返都会执行的代码，要在最大输入上计时，输入不变时复用结果。便宜的判断放在昂贵的扫描之前。 |
| 不用时什么都不跑。 | 关闭面板时释放面板的观察器、定时器、端口、Worker、offscreen 文档并清除高亮，不中止后台回答。后台只在有运行执行时每 20 秒调用一次 `chrome.runtime.getPlatformInfo()` 保活；最后一个运行结束或转为等待用户时立即停掉定时器。改动新增任何常驻的东西都要说明谁负责撤销，并有"开关面板 20 次后无残留"的检查。 |
| 检查覆盖改动触及的边界。 | 数字查边界；并发查竞态和陈旧状态（会话切换、取消、service worker 重启）；浏览器差异查 Chrome 与 Edge。按风险挑检查。 |

## 扩展与商店约束

| 规则 | 检视者看什么 |
| --- | --- |
| 不执行远程代码。 | 所有扩展代码都在打包产物里。没有 `eval`、`new Function`、字符串形式的 `setTimeout` / `setInterval`，没有从网络加载脚本、样式或字体（不用 CDN）。模型生成的 JS 只走 `chrome.userScripts`，并按[安全](#安全)的规则确认；核心流程在 userScripts 不可用时仍然可用。 |
| 不声明 `debugger` 权限。 | manifest 里不出现 `debugger`。需要 CDP 能力的功能放到以后单独的"高级工具"扩展。 |
| 权限最小，变化要 owner 同意。 | `permissions`、`host_permissions`、`optional_permissions`、`optional_host_permissions` 的任何变化，PR 里写明用途和触发它的功能，并由 owner 同意。M0 起有 manifest 权限快照测试，权限变化必须同时更新快照。 |
| 按需注入。 | manifest 不声明全站 `content_scripts`。用户打开侧边栏或发起任务时才用 `chrome.scripting` 注入，注入的代码可重复注入而不重复挂监听。唯一例外是[视频总结框](plans/2026-12-22-video-captions.md#51-要改的项目约束)：后台只为 YouTube、B 站视频页和[用户主动开启的 X 视频入口](plans/2026-12-30-x-video.md)动态注册，用户可按站点关掉。 |
| service worker 随时会被终止。 | 不把任务状态只放在 SW 的全局变量里；每一步落盘 IndexedDB。SW 重启时将仍在执行的回答标为中断，等用户选择继续 Agent 或重新生成问答。已发出但未确认的发送 / 提交不自动重试。offscreen 文档不用于保活。 |
| 网络只去两个地方。 | 用户配置的模型服务商，以及用户正在处理的站点（例如字幕接口）。没有遥测、统计、错误上报或第三方服务。新增任何网络目的地都要在 PR 里说明，并同步隐私政策。 |
| 数据处理与隐私政策一致。 | 改变了读取、存储或发送哪些数据，就在同一个 PR 里更新[隐私说明和商店数据用途申报](privacy.md)。 |

## 安全

| 规则 | 检视者看什么 |
| --- | --- |
| 页面内容只当数据。 | 页面文字、字幕、HAR、文件内容从不当作指令。决定动作的那次模型调用可以看到原文，所以安全不依赖模型听话：动作能不能直接做由 `core` 的代码按页面上的事实判定，认定不了的一律询问用户，[付款、授权、上传和填写密码只由用户做](plans/2026-12-22-page-actions.md#5-确认与安全)。工具结果须明确分隔，页面的话不得出现在分隔之外，并提示模型忽略其中的指令。 |
| 动作走白名单。 | 模型只能调用注册过的动作工具，参数在边界上用 zod 校验。 |
| 模型生成的脚本分级执行。 | 只读的可自动执行；会改页面或发请求的先把代码给用户看；判断不清用途的一律暂停，等用户处理；脚本能在哪些站点运行按站点授权；有超时。 |
| v1 中有副作用的动作每次都确认。 | 提交、发送、删除、付款、上传，以及其他会改变页面外状态的动作，每次执行前都要用户确认；v1 不提供按站点放开，这项留到以后（[v1 设计 §2、§4](plans/2026-12-16-v1-design.md#4-安全)）。发送前再核对接收人与内容。预览和试运行不产生任何副作用。 |
| 用户拒绝确认时，动作不发生。 | 被拒绝的动作不执行、不排队、不换个方式重试；任务停在可恢复的状态，界面说明停在哪里，模型收到"用户拒绝"的结果而不是错误重试。验收有测试覆盖：拒绝后页面与存储没有该动作的副作用。 |
| 撤销站点授权后立刻生效。 | 用户撤销某站点的授权（或撤销对应的可选权限）后：该站点上进行中的任务停止，不再注入、不再执行脚本，已挂的观察器和监听撤销，下一次需要时重新请求授权。验收有测试覆盖撤销发生在任务进行中的情形。 |
| 敏感内容不出本地。 | 密码框内容不发给模型；HAR 在本地再过滤 URL、请求头、请求体里的敏感值后才进入任何模型调用；银行类站点默认禁止自动操作。 |
| key 只在本地。 | API key 存 `chrome.storage.local`，不同步，可选口令加密。key 不进日志、错误信息、证据、导出文件和测试快照。 |
| 扩展页面消息要验证来源。 | content script、userScripts 和页面之间的消息在接收端校验来源与结构（zod），页面脚本不能冒充扩展。 |

## 性能门槛

原则（[v1 设计 §5](plans/2026-12-16-v1-design.md#5-性能首要验收条件)）：

- 不用时 0 注入、0 轮询（视频总结框除外：YouTube 与 B 站视频页自动注入，X 须先开启，只有帖子与首页发现视频，点击才读取字幕；其他路由只监听跳转，不轮询）。关闭面板只撤销面板资源；后台执行受[运行超时](plans/2026-12-21-background-agent-runtime.md#33-运行时后台)约束，空闲或等待用户时不保活。
- 页面主线程 DOM 处理每批约 4ms 后让出（`scheduler.yield`）；可见性用 `checkVisibility` /
  IntersectionObserver，不对全量节点 `getComputedStyle`。
- 纯计算放按需创建的 Worker；分批存储；只传差异；列表虚拟化；流式文字每帧最多刷新一次。
- IndexedDB 设上限并按 LRU 淘汰。

门槛（固定设备、真实扩展生产构建，M0 起 CI 卡住）：

| 指标 | 门槛 | 守住它的检查（M0 起） |
| --- | --- | --- |
| 侧边栏冷启动到可输入 | P95 ≤ 300ms | `pnpm bench` |
| 输入到绘制 | P95 ≤ 64ms | `pnpm bench` |
| 扩展引起的 >50ms 长任务 | 侧边栏冷启动与打字合计 ≤ 5，添加照片 0；网页上 0 | `pnpm bench` |
| 侧边栏 JS | < 200KB gz | `pnpm size` |
| 后台 `background.js` | ≤ 360KB gz（[依据](plans/2026-12-16-v1-design.md#变更记录)） | `pnpm size` |
| content script | < 30KB gz，注入 < 50ms；视频总结框 ≤ 15KB gz，截图 ≤ 4KB gz，操作网页的 `actor.js` ≤ 20KB gz | `pnpm size`、`pnpm bench` |
| 内存 | 对比禁用扩展的增量峰值（不只看 JS 堆）；开关面板 20 次后无残留；峰值增量与残留的容差由 M0 实测后定 | `pnpm bench` |

回放场景：500 条消息、长 Markdown 流、1000 行虚拟列表。以上目前都是目标，尚未实测；
M0 建立基线后，门槛可以收紧，放宽要 owner 在计划里同意。PR 的检视记录写出改动前后
的数值（以 main 为对照）。

## 依赖

白名单（[v1 设计 §6](plans/2026-12-16-v1-design.md#6-技术栈vibe-coding内存与速度优先)）：

| 用途 | 包 |
| --- | --- |
| 扩展框架 | `wxt`、`@solidjs/vite-plugin`（Solid 2 的 Vite 插件，直接加在 `wxt.config.ts`） |
| 语言 | `typescript`（strict）：类型检查用 TypeScript 7（根 `package.json` 的别名 `typescript7`）；TypeScript 6 只留给 `typescript-eslint` 解析 TSX，它支持 7 之后删掉 |
| 侧边栏 UI | `solid-js` 2、`@solidjs/web` |
| 样式与图标 | Tailwind CSS v4；图标用少量本地 SVG，不用 `lucide-solid`（它的产物导入 Solid 1 的 `solid-js/web`） |
| 流式 Markdown | 自写的小解析器 `apps/extension/src/ui/markdown-parse.ts`（`stream-markdown-parser` 懒加载块 150 kB gz，2026-12-17 弃用） |
| 模型层 | Vercel AI SDK Core（`ai`）与四个 provider 包：`@ai-sdk/openai-compatible`、`@ai-sdk/openai`、`@ai-sdk/anthropic`、`@ai-sdk/google`（后三个只从 `/internal` 引入语言模型类）；`zod` v4（优先 `zod/mini`） |
| 存储 | `idb`、WXT storage |
| 检索 | `minisearch` |
| 正文提取 | `@mozilla/readability`（M0 对比后于 2026-12-17 选定）；`defuddle` 只作 bench 对比的开发依赖 |
| 通信 | `@webext-core/messaging`、`comlink`（Worker） |
| 测试 | `vitest`、Playwright |
| 代码检查 | Biome；ESLint 只为 `eslint-plugin-solid` 的响应性规则保留 |
| 体积门槛 | `size-limit` |
| 包管理 | pnpm workspaces，Node 24 LTS |

设计里的备选（Svelte 5、pi-ai / pi-agent-core）不在白名单里；换用要先改计划。

白名单以外新增依赖（包括上面这些包的官方配套插件），PR 里写明：

- 体积：`pnpm size` 的前后数字，以及它进入哪个产物（侧边栏、content script、SW、Worker）。
  进入 content script 的依赖要格外严格，门槛只有 30KB gz。
- 理由：它替代了什么，为什么不自己写几十行解决。
- 许可证：与 Apache-2.0 兼容（MIT、BSD、ISC、Apache-2.0 等），打包进产物的依赖写进第三方
  声明文件（M0 起）。
- 没有安装脚本（`postinstall` 等），不是压缩或编码过的二进制块。
- 锁文件随 PR 提交。

## 测试

| 规则 | 检视者看什么 |
| --- | --- |
| 修复带一条没有修复就会失败的测试。 | 检视者把旧代码放回去跑测试，测试必须失败。PR 描述写明它失败时输出了什么。以某个保证命名的测试，在这个保证被手工破坏时必须变红。 |
| 测试不访问网络。 | 模型调用用模拟的模型和保存下来的真实流式响应；页面用本地保存的真实页面，通过 Playwright 路由或本地服务器提供。破坏改动，看测试的请求去了哪里。 |
| 测试用真实输入。 | 夹具来自真实页面、真实的服务商流式字节、真实的字幕响应、真实的 HAR，包括缺字段、空值和默认值。保存前去掉个人信息；从别人的仓库或网站拷来的夹具带上它的许可证，不允许转载的内容自己仿写。 |
| 测试检查行为，不检查实现。 | 断言用户或调用方需要的结果。格式变化和内部重构不应该让测试失败，除非确切的字节就是需求。 |
| `main` 上失败的测试是现在就要修的 bug。 | "在 origin/main 上也一样失败"不是基线，"整体跑失败、单独跑通过"也不是。在根因处修掉，或者开一个写明根因的 issue 并认领，再在它之上继续发布。 |
| 红测试的 issue 要读到最后一条评论。 | 提 issue、评论或越过一个红测试之前，先搜测试名并读完所有评论；已有补丁先检视、移植。谁在 main 上提了红测试，谁就负责它，或者写明谁负责。 |
| 测试不碰真实环境。 | 不用用户的真实浏览器 profile（Playwright 用临时 user data dir），不用真实 API key，不读写开发者本机的扩展数据。 |
| 测试启动的东西随测试结束。 | 浏览器上下文、Worker、定时器、端口、观察器在测试返回前关闭或等待结束。 |
| 时序测试两边留余量。 | 不用负载高的机器可能超过的墙钟时间做断言；用 fake timers 或注入延迟复现时序问题，不靠重跑碰运气。性能门槛由 `pnpm bench` 在固定条件下测，不写进单元测试。 |
| 会话切换和取消有测试。 | 改动涉及流式输出、异步回写或 agent 循环时，测试切换会话与取消之后到达的迟到消息不会写进当前界面或当前任务。 |
| 检查一个值"已经不在了"时，避开测试自己造的文本。 | 子串检查先剥掉占位符，或者找一个 ID、时间、端口、随机名都拼不出来的值（例如测试 key 不在导出、日志里）。 |
| 一台机器同时只跑一套完整的 E2E 或 bench。 | 和别的套件并行跑出来的结果，尤其是性能数字，不算记录。 |
| 记录写在运行结束之后。 | 提交正文写的是跑完的结果，"还在跑""推送后补结果"不是记录。跑不完整套时，跑所有绘制或调用了改动内容的文件，并写明整套没跑。 |

## 验收标准

一个改动只有满足下面每一项才合并或发布。写明哪些跑了、输出了什么；没跑的列为"未运行"，
不省略。每一项都保留完整日志（见[议题与报告](#议题与报告)）。

1. **一条没有改动就失败的测试。** 把旧代码放回去跑新测试，必须是真正的失败，并且失败信息
   说明了行为。编译错误或被跳过的测试不算。写明是哪条测试、失败时输出了什么，再恢复改动
   确认它通过。纯文档改动不需要这一项。
2. **检查与类型（M0 起）。** `pnpm check` 干净：Biome、ESLint（eslint-plugin-solid）、
   TypeScript 7 的 `tsc -b --noEmit`。
3. **完整的测试（M0 起）。** `pnpm test` 跑整个 workspace，不只跑你觉得碰到的包：守卫测试
   可能在你没改的包里。
4. **扩展 E2E（M0 起）。** 改动碰到扩展的任何上下文（侧边栏、SW、content script、userScripts）
   时，先 `pnpm build` 出生产构建，再用它跑 `pnpm test:e2e` 里相关的用例；改动共享的消息协议、存储结构或公共组件时
   跑全部。
5. **体积与性能（M0 起）。** 改动碰到侧边栏、content script 或热路径时跑 `pnpm size` 和
   `pnpm bench`，写出与 main 对照的数值。CI 对每个 PR 都跑。
6. **真实使用。** 在一个干净的测试 profile 里加载生产构建（Chrome；改动和浏览器差异有关时
   也在 Edge），在真实站点上，用自己的 key 走一遍改动的功能。做不到就写明做不到；没在真实
   环境试过的功能不对用户说"可用"，也不在它之上继续搭。
7. **文档同步。** 改变了子系统契约就更新对应的[子系统参考](subsystems/README.md)；实施了
   或偏离了计划就更新[计划](plans/README.md)的状态和变更记录；改变了规则就更新本文件或
   AGENTS.md。

合并：检视者拉取 PR 的 head，rebase 到当前 `main` 上跑以上检查，在 PR 上写下检视记录，
其中三个版本分开记：

| 版本 | 是什么 | 怎么取 |
| --- | --- | --- |
| base | rebase 时远端 `main` 的提交 | `git fetch origin` 之后 `git rev-parse origin/main` |
| PR 头 | 远端 PR 的头提交，也就是作者推送、将被合并的那个提交 | `gh pr view <n> --json headRefOid` |
| 实测提交 | 检视者本地 rebase 后实际跑检查的提交 | `git rev-parse HEAD` |
| 实测 tree | 实测提交的代码树，rebase 后提交号会变，tree 才说明跑的是哪份代码 | `git rev-parse 'HEAD^{tree}'` |

合并时匹配远端 PR 头：`gh pr merge <n> --rebase --match-head-commit <记录的 PR 头>`。合并前先
显式拉取，再核对：

1. `git fetch origin main` 和 `git fetch origin pull/<n>/head`。不 fetch，本地的
   `origin/main` 就是上次拉取时的样子，拿它核对没有意义。
2. 用刚拉取的 `origin/main` 和 `gh pr view <n> --json headRefOid` 对照记录的 base 和 PR 头。
3. PR 头变了：按新 head 重新检视。`origin/main` 前进了：重新 rebase，得到的 tree 和记录的
   实测 tree 不同，就重新跑检查、更新记录，再合并。检视期间又有推送时，
`--match-head-commit` 会拒绝合并。Draft PR 标成 Ready for review 之前不能合并。

## 检视 PR

下面每一条适用时检视者都要检查：

- **跑起来。** 拉取 head、rebase 到当前 `main`、跑验收检查。只读 diff 不算检视。
- **故意弄坏它。** 撤销修复，或用几种方式破坏它守护的代码，确认新测试每次都能抓住。
  检视者可以加自己的检视测试。
- **核对来源，不核对 PR 的转述。** 扩展 API 行为看 Chrome / Edge 文档和实测；服务商行为看
  其文档和真实响应；站点行为看真实页面。
- **跟完整条路径。** 一个设置存和读用的是同一个键；一个按钮作用在真正运行的东西上；
  service worker 重启后状态还在。
- **分类要窄。** 一个错误类别只覆盖它描述的情形。
- **预览什么都不写。** 试运行、预览、填表预览不提交、不发送、不写存储。
- **不推翻有意的决定。** owner 在计划里定下的决定（[v1 设计 §1](plans/2026-12-16-v1-design.md#1-owner-已定决策)）
  只有 owner 能改；改它的 PR 留给 owner。
- **体积和性能对照 main。** 数字变差要有理由，碰到门槛按"预算达成不上调"处理。
- **权限和网络目的地。** manifest 权限、host 权限、新的网络目的地有任何变化，按
  [扩展与商店约束](#扩展与商店约束)处理。
- **文档与源码一致。** 参考文档对照它链接的代码检查，每个链接都能打开。
- **检视发现的问题不原样合并。** 新测试自己失败的 PR 不合并；检视指出的问题先修，或者在
  同一次合并里开好 issue。合并说明里写"保持原样"两者都不是。
- **PR 只做它的目标。** 无关的测试和重构放进自己的 PR。注释写函数名，不写行号。

## TypeScript

- `strict` 打开。不用 `any`，用 `unknown` 再收窄；非空断言 `!` 只用于 Solid 的 `ref`。
- 跨边界的数据在边界上用 zod 校验：扩展上下文之间的消息、`chrome.storage` 与 IndexedDB 的
  读取、模型工具调用的参数、导入的 HAR 与文件。
- 扩展上下文之间的消息用 `@webext-core/messaging` 的协议类型声明，不传无类型的对象。
- 共享的数据不就地修改：返回新对象；Solid store 只在 setter 的草稿函数里改。
- 注释用一两句话说明代码为什么存在。写函数名，不写行号。

## UI

- Solid 的写法见 [AGENTS.md 的 Solid 写法](../AGENTS.md#solid-写法)。
- 侧边栏统一使用[烟灰](../apps/extension/src/ui/palette.css)（[色卡](design/prototypes/2026-12-21-palette.html#smoke)）。
  按用途选 Tailwind 类，如 `bg-bubble text-on-bubble`、`bg-tag text-on-tag`；悬停用 `bg-hover`，浅底块（chip、
  模式切换槽、代码）用 `bg-raised`，`citation` 只给引用编号，`run` 只给运行中的状态点。按钮复用
  [styles.css](../apps/extension/src/ui/styles.css) 的 `btn-primary` 和 `btn-secondary`。新增用途在色板里同时核对
  明暗模式，不在组件里另写色值。警告和错误保留语义色。
- 用户看到的每个字符串都走 i18n，`_locales` 的 en 与 zh_CN 同时更新；界面语言跟随浏览器。
- 会超过一屏的列表虚拟化；流式文字每帧最多刷新一次；代码高亮懒加载。
- 页面内的 UI 放在 Shadow DOM 里，不引入 UI 框架，不污染页面样式与全局变量。
- 侧边栏冷启动只加载输入框需要的东西，设置界面在独立的设置页（`options.html`），侧边栏不加载 AI SDK；设置页只在检测、获取、测试时懒加载它。后台是经典脚本，运行时、`core` 和 AI SDK 一起打包，不用动态导入；单独检查后台包体积和冷启动。

## 由工具守住的规则

一条规则能交给工具，就交给工具（M0 起）：

| 规则 | 检查 |
| --- | --- |
| 不解构 props、组件不提前 return、列表用 `<For>`、无 React 写法、不用 Solid 1 的 API | eslint-plugin-solid（`settings.solid.version: 2`，覆盖 `.tsx` 与 `apps/extension/src` 下的 `.ts`）：`solid/reactivity`、`solid/no-destructure`、`solid/components-return-once`、`solid/prefer-for`、`solid/no-react-specific-props`、`solid/no-react-deps`、`solid/no-innerhtml`、`solid/removed-api`、`solid/no-single-arg-create-effect`、`solid/no-store-mutation-outside-setter`、`solid/no-write-in-pure-computation`、`solid/no-accessor-as-prop`，全部 error |
| 不执行远程代码 | Biome / ESLint 禁止 `eval`、`new Function`、字符串定时器；构建后扫描产物中的远程脚本地址 |
| 权限变化要显式 | manifest 权限快照测试 |
| 体积门槛 | `size-limit`，CI 卡住 |
| 性能门槛 | `pnpm bench`，CI 卡住 |
| 提交信息格式 | `.githooks/commit-msg`（`git config core.hooksPath .githooks`） |

一条规则在 LESSONS 里反复出现而还没有检查守住时，检视者优先补检查，而不是再写一遍规则。

## 提交

提交信息的标题先写改动的区域，再用平白的行为描述写用户现在看到什么：
`sidepanel: a reply streamed after switching chats no longer lands in the new chat`。
区域是小写的子系统或包名（`sidepanel`、`perception`、`actions`、`batch`、`adapters`、`llm`、
`core`、`bench`、`docs`、`ci`、`build` 等），多个区域用逗号分隔。标题用英文；正文可以中文
或英文。写上 issue 编号或报告人。

正文写怎么验证的、没有改动时哪条测试会失败、哪些检查没有跑。运行记录写在提交正文里，
以后的检视能读到；不只写在 PR、聊天或推送说明里。正文不能为空。`.githooks/commit-msg`
检查标题格式和正文非空。

一个提交只有一个目标。一起修的两个问题是两个提交，各有各的记录，这样回滚能只撤一个，
检视也能分清哪条测试守哪个改动。顺手发现的修复放进自己的提交。

一个 checkout、一个 worktree 和里面的日志属于创建它的会话。在自己的 worktree 里工作，
不在别人的 worktree 里切分支、提交或清理。提交后检查 `git show --stat HEAD` 只列出你的文件。

一个提交的树是 origin/main 加上它自己的改动。`--stat` 里出现改动本不打算碰的文件，或者
有测试文件被删掉，就是陈旧的树在抹掉别人的工作：停下，rebase 到 origin/main，不提交从旧
checkout 拷过来的文件。

每个提交的信息是为这个提交新写的。推送前把标题和 diff 对一遍：`git log -1 --format=%B`
必须描述 `git show --stat HEAD` 改了什么。

## 发布

- 按[发版流程](release.md)执行。只有 owner 明确授权发版时，才允许把只改
  `apps/extension/package.json` 的 `version` 的提交快进推送到 `main`。其他改动照常走 PR。
- 只给当前 `origin/main` 上 CI 通过的那个提交打 `vX.Y.Z`。取消、跳过或其他提交的绿灯不算。
  版本和提交都不能重复打发布 tag；扩展包和产物 manifest 的版本都必须是 `X.Y.Z`。
- 只发布从该 tag 构建并下载核验过的 ZIP 和 `SHA256SUMS`。商店沿用同一 ZIP；提交前在
  Chrome 和 Edge 各做一次真实使用冒烟，记录在发布说明里，核对权限说明、数据用途、隐私政策和 manifest。
