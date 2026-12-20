---
title: M1 前的技术栈调整
status: done
date: 2026-12-20
updated: 2026-12-20
owner: sidesloth owner
authors: [claude]
decided: 2026-12-20
supersedes: none
superseded-by: none
---

# M1 前的技术栈调整

> 来源：owner 要求对照 Read Frog（`references/read-frog`，v1.70.0，commit `47d84a38`）重新审视技术栈。
> 初版清单出自会话 sess_a51330d2；本文核对其中的版本与兼容性事实后重写，并采纳了 gpt 的检视
> （会话 sess_52c67d77）。实现中如需偏离，先更新本文并取得 owner 同意。

## 0. 定位

目标：**在不改变用户可见行为、不降低性能、不破坏安全边界的前提下，完成 owner 已定的 Solid 2 与
TypeScript 7 迁移。** 只有直接服务于这个目标的工作才放进本计划。

M0 的 17 个提交已完成，剩余验收项（商店未公开安装、真实模型评测、Chrome / Edge 手动清单）都在等外部条件。
M1 以后侧边栏代码会快速增加，框架迁移的成本随之上升，所以在 M1 前完成。

## 1. 已定决策

| 项 | 决定 | 状态 |
| --- | --- | --- |
| 代码基础 | 继续 sidesloth，不 fork Read Frog。`references/` 只读思路，不拷贝代码（GPLv3 / 商业双许可，与 Apache-2.0 不兼容） | owner 已定 |
| UI 框架 | M1 开工前从 Solid 1.9 迁移到 Solid 2 | owner 已定 2026-12-20 |
| TypeScript | M1 开工前用 TypeScript 7 做类型检查。只有 ESLint 的 TSX 解析（typescript-eslint）继续用 TypeScript 6，直到 typescript-eslint 支持 7；`.size-limit.mjs` 改用 Vite 的 `parseAst`，不再依赖 TypeScript | owner 已定 2026-12-20 |
| 迁移方式 | 就地迁移，不从头重写。Solid 相关的 8 个文件按 Solid 2 的写法重写，其余代码只做必要的改动，见 §2 | owner 同意 2026-12-20 |
| 存储 | 继续用 idb。2026-12-20 实测（Vite 8 打包、目标 chrome116、最小化后 gzip，同样只做"建库、写一条、按索引读"）：idb 1.6 KB gz，Dexie 4.4.7 34.0 KB gz。`chat-store` 由 `App.tsx` 静态导入，会进侧边栏首屏，换成 Dexie 会让首屏 JS 接近翻倍（M0 记录的首屏为 38.43 KB gz）。现在只有 2 个表、4 个方法，Dexie 的查询与迁移便利用不上。M3 做批处理和证据系统时再按真实负载评估；届时 Dexie 只能在那些功能里懒加载，并使用单独的数据库，不能和 idb 管理同一个库的版本。数据模型：会话仍按条存消息，不改用 Read Frog 那种"整段消息数组存在会话记录里"的写法。2026-12-20 在 Playwright Chromium 153 里实测（消息结构同 `bench/lib/seed.ts`，回答长到 9128 字）：流式保存时主线程上 `put()` 的耗时，我们恒为约 0.1 ms，整条写入在 1000 / 3000 条时为 1.6 / 4.9 ms（p50），随会话长度增长；打开会话则是整条写法更快，1000 / 3000 条时为 1.5 / 3.4 ms，我们是 6.4 / 18.3 ms。200 条以内两者都在 1.5 ms 以内，差别可以忽略，所以不值得为此重写存储。保留现状的理由：写入成本不随会话长度增长，而写入发生在侧边栏主线程上；以后如果要只读最近一部分，按条存储能做到，整条存储做不到；M2 的 agent 任务检查点可以考虑"一个任务一条记录、每步整条写入"，因为步数有上限，而且需要整体一致 | owner 同意 2026-12-20 |
| 组件库 | 现在不引入。M2 出现第一个真实的复杂交互组件（审批弹窗）时，先看原生 `<dialog>` 能否满足；不满足再评估 Kobalte 2（几个候选里唯一支持 Solid 2 的），比较体积、无障碍和维护成本 | owner 同意 2026-12-20 |
| 图标 | 不用 `lucide-solid`（它的编译产物导入 `solid-js/web`，Solid 2 下不可用）。需要时用少量本地 SVG；引入时一并解决许可证声明，因为 `THIRD_PARTY_NOTICES.md` 只从生产依赖生成 | owner 同意 2026-12-20 |
| Agent Runtime | 只先定约束，具体用哪个 SDK API 编排留到 M2：工具执行权在扩展手里；每个有副作用的动作单独确认；同一标签页的动作串行；循环跑在侧边栏页面里，面板关闭即停，Service Worker 不保活；结果未知的已发出动作不自动重试；恢复任务前重新核对站点、页面与授权；固定流程不进 agent 循环。注意 AI SDK 的 `stopWhen` 限制的是模型步数，不是审批边界：一个步骤里可以有多个工具调用，带 `execute` 的工具会被自动执行。`Llm` 接口等出现真正的调用方时再扩展 | owner 同意 2026-12-20 |

## 2. 重写还是就地迁移

owner 表示可以接受完全重写。结论是**不重写**，理由如下（行数为 2026-12-20 统计，含测试）：

| 部分 | 行数 | 依赖 Solid / TS 版本吗 |
| --- | ---: | --- |
| `packages/perception`（Readability 提取、分块、锚点、高亮） | 1096 | 否；Biome 禁止 packages 导入 `solid-js` |
| `packages/core`（总结、问答、BM25） | 846 | 否 |
| `packages/llm`（模型网关） | 762 | 否 |
| `apps/extension/src/platform`（设置、权限、存储、注入） | 1009 | 否 |
| `apps/extension/e2e`、`bench`、`scripts` | 2344 | 否；E2E 按 `data-role` 选择元素，不依赖框架 |
| `apps/extension/src/ui` 与 `src/chat`、`entrypoints/sidepanel` | 约 2000 | 是：导入 `solid-js` 的只有 8 个文件 |

- 大约四分之三的代码与框架无关，而且承载着已经验证过的行为：按需注入、按站点授权、key 跨 origin 清除、
  引用高亮、迟到消息处理，以及性能、体积、E2E、发布检查这些门槛。重写这部分只会丢掉验证，换不来什么；
  同时会让 M0 的验收重新开始。
- 和框架相关的那四分之一，正是 Solid 2 语义变化影响最大的地方（store 写法、写入要等到微任务后才可读、
  `onSettled`、`Loading`）。照着 1.x 逐行翻译容易把旧的时序假设带进来，所以这 8 个文件按 Solid 2 的写法
  **重写**：以现有单测、E2E 和 bench 作为行为规格，不改模块边界和对外接口（`ChatDeps`、`ChatStore`、消息结构）。
- 工程骨架（WXT 配置、manifest、CI、门槛脚本、文档体系）保留。

## 3. 范围

做：§4.1 到 §4.6，顺序即提交顺序。

不做：

- **会话消息分页。** M0 计划变更记录（2026-12-17，阶段 4 第 13 步）明确决定 `ChatStore.open` 返回全部消息、
  由列表按窗口显示最近 50 条，这是有意的设计，不是漏做。只有实测证明长会话恢复或内存确实有瓶颈时，才另写
  计划。届时要把四件事分开决定：界面显示多少条、内存里缓存多少条、模型用多少历史（按完整问答对和 token
  预算，不能因为用户点了"加载更早"就变）、数据库保留多少条（这是产品决策，分页不等于存储上限）。
- Dexie 对比、组件库对比、AI SDK 补丁升级（没有具体问题要它修）、`pnpm analyze`、Node 与 pnpm 升级、
  manifest 权限变化、M2 的实现。

## 4. 设计

每一步一个 worktree、一个分支、一个 PR，按[开发工作流](../workflow.md)走。**文档跟着让它成立的代码一起改**：
白名单与 AGENTS.md 的 Solid / TypeScript 内容分别在 §4.4、§4.5 的 PR 里改。

### 4.1 `chore: ignore references`

有 `references/` 的工作区里，`biome check .` 扫到 2722 个文件、报 9808 个错误，`eslint references` 报
4373 个错误，本地 `pnpm check` 失败（CI 不受影响）；GPLv3 代码也可能被误提交。

- `.gitignore` 加 `references/`（Biome 读 git 忽略文件，会一起生效）；`eslint.config.js` 的 `ignores` 加 `"references/**"`。
- 验证：有 `references/` 时 `pnpm check` 通过。不改契约，只写 PR 描述，先于本计划合并。

### 4.2 `docs: reconcile stack decisions`

本文 accepted 后提交：

- v1 设计正文里过时的地方，改成和变更记录里已有的决定一致：§2 与 §3 要点 3 的 Defuddle 改为 Readability
  （v1 变更记录 2026-12-17 已记录，"正文不改"）；§6 的流式 Markdown 改为自写解析器（M0 变更记录阶段 3
  第 12 步已记录）。
- 写入本文 §1 的决定：§6 的 UI 框架与语言两行注明"迁移中，见本文"；§3 要点 2 与未决问题表的 Agent Runtime
  改为 §1 的约束。
- v1 设计变更记录加一行；[plans/README](README.md) 状态表同步。

### 4.3 `bench: migration baseline`

先补齐测量上的盲点，再在同一台机器上记录 Solid 1 的基线。

- 修正打字场景的样本问题（`bench/perf/run.ts`）：没有交互样本时，现在会报 0 ms（`interactions.length ? interactions : [0]`）。
  改为把该场景判为"未测得"并失败；键盘与点击交互分开统计。
- 加一个打字场景：先通过"加载更早"把 500 条消息全部渲染出来，再测输入。现有的 500 / 1000 条场景只等前 50 条
  渲染完（`Math.min(messages, 50)`），测的是大数据库下的首屏，不能代表长会话全部展开。新场景先只报告；
  §4.5 的合并条件里，它不得比基线差超过 20%。
- 补行为回归测试（在 Solid 1 上先通过，作为 Solid 2 的规格），重点放在"持久化下来的终态"，而不只是内存里的 store：
  - 连续添加一问一答：内存和数据库里都有完整的一问一答。
  - 最后一帧还没绘制就收到结束事件：最后一段文字、引用、`calls` 与 `done` 都写进了数据库。
  - 流式中途出错：已输出的内容保留，错误写进了数据库。
  - 用户停止：直接读原始数据库记录，状态已经是 `stopped`；不能靠重开时 `open()` 把 `streaming` 修成 `stopped` 来通过。
  - A→B→A 切换会话：旧运行的迟到事件不影响新运行。现有的假模型（`packages/llm/src/testing.ts`）发现中止信号后会
    自己停止输出，迟到消息根本到不了聊天层；要加一个忽略中止信号的测试替身，让旧事件真正到达被测代码。
  - 设置页反复打开关闭：订阅不重复，关闭后没有异步回写。
  - Markdown 流式更新与长回答分帧渲染：DOM 正确更新，引用可点击；面板关闭后剩余帧被取消。
- 依次运行 `pnpm build`、`pnpm size`、`pnpm bench`、`pnpm bench:memory`（后三项读取构建产物），结果写进 §6。
  `bench:memory` 的 20 次开关打开的是普通标签页，不是真实侧栏，记录时注明。

### 4.4 `ci: typescript 7 for type checking`

背景（2026-12-20，Windows 开发机）：

- `npx -p typescript@7.1.2 tsc -b --noEmit --force` 在当前代码上 0 个错误，两次 1764 / 1551 ms，其中 npx 启动约
  1491 ms；同条件 `pnpm exec tsc -b --noEmit --force`（6.0.3）为 3528 / 3466 ms。
- `typescript-eslint` 8.76.0 与 canary 都要求 `typescript <6.1.0`；TypeScript 7 的包主入口只导出版本号，
  `typescript-estree` 与 `.size-limit.mjs` 用到的 `ts.createSourceFile` 都不存在。
- WXT、Vite、Vitest、Playwright、Node 的类型剥离都不导入 `typescript` 包。TypeScript 7 的 `bin/tsc` 是 JS 启动脚本，可以直接用 node 运行。

- TypeScript 7 自带的程序化 API（`typescript/sync`、`typescript/async`）是另一套接口：通过 `API`、`Project`、`Snapshot`
  等类与原生进程通信。typescript-eslint 没有改用它；`.size-limit.mjs` 只是扫描产物里的 import，为此启动一个原生进程不划算。
- Vite 8.4.4 导出 `parseAst`（ESTree 格式），足以扫描静态 import / export。

做法（只隔离 TS 7 编译器，ESLint 配置不动）：

- 根 `package.json` 保留 `typescript ~6.0.3`，只给 typescript-eslint 用；新增别名依赖 `"typescript7": "npm:typescript@~7.1.2"`。
- `check` 脚本里的 `tsc -b --noEmit` 改为 `node node_modules/typescript7/bin/tsc -b --noEmit`。
- `.size-limit.mjs` 的 `panelScripts` 改用 Vite 的 `parseAst`：遍历 `ImportDeclaration`、`ExportNamedDeclaration`、
  `ExportAllDeclaration` 的 `source.value`，和现在一样忽略动态 `import()`。根 `devDependencies` 加 `vite`，版本与
  `bench/package.json` 一致（8.4.4，WXT 本身也依赖它），在 PR 里按白名单外依赖说明。
- 代码规范白名单的"语言"一行写明：TS 7 用于类型检查，TS 6 只给 typescript-eslint 解析用，typescript-eslint 支持 7 后删除。

验证：

- CI（Linux）与 Windows 开发机上 `pnpm check` 都通过，并记录完整 `pnpm check` 的冷启动耗时，前后对比。
- 在 `packages/llm/src` 里故意写一个类型错误，`pnpm check` 失败；在 `.tsx` 里故意解构 props，`pnpm check` 报
  `solid/no-destructure`；`pnpm size` 的输出与迁移前逐项相同。

### 4.5 `sidepanel: solid 2`

背景（2026-12-20 核对）：

- `solid-js` 2.0.0 于 2026-11-17 发布，现为 2.0.5；1.x 仍在维护（1.9.21，2026-12-12）。
- `@wxt-dev/module-solid` 1.1.4（最后更新 2025-09）绑定的 `vite-plugin-solid` 2.x 只支持 Solid 1。这个模块只做两件事：
  加 Vite 插件、注册自动导入预设，我们配置了 `imports: false`，后者用不到。
- `@solidjs/vite-plugin` 3.0.1 的 peer 是 Vite 8/9、`solid-js` 2、`@solidjs/web` 2；WXT 0.21.5 用 Vite 8。
- Solid 2 删除了 `solid-js/web` 与 `solid-js/store`；JSX 运行时在 `@solidjs/web/jsx-runtime`。写入要到微任务之后
  才可读；开发模式下也限制在组件函数体和纯计算里写入。
- eslint-plugin-solid 0.20.1 支持 Solid 2，主入口带 `configs.v2`。现有 ESLint 配置只覆盖 `**/*.tsx`，
  `src/chat/chat.ts` 完全没被检查；扩大覆盖范围后，它有 4 条 `removed-api` 和 2 条 `reactivity` 诊断。
- 只读扫描共 15 处 API 改动，另有 25 处 1.x 路径式 store setter。lint 抓不到的时序风险：`chat.ts` 的
  `addMessage`、连续添加问答、流式结束与出错时的最终写入、取消，这几处都是先写 store 再马上读出来保存。

做法（PR 内按这个顺序，前一步不通过就停下评估）：

1. 换依赖、能构建：`solid-js` 与 `@solidjs/web` 改为 `^2.0.5`，加 `@solidjs/vite-plugin`，删 `@wxt-dev/module-solid`；
   在 `wxt.config.ts` 的 `vite.plugins` 里加 Solid 插件，`build.target` 保持 `chrome116`；`jsxImportSource` 改为
   `@solidjs/web`；`biome.json` 两处 `noRestrictedImports` 加 `@solidjs/web`、`@solidjs/**`。
   ESLint：`files` 扩大到包含 Solid 逻辑的 `.ts`（至少 `apps/extension/src/**/*.ts`），设 `settings.solid.version: 2`；
   规则逐条写明，不直接套用预设，避免悄悄降低现有规则的级别。
   → 验证：`pnpm build` 出产物，侧边栏能打开；Vitest 用的是 Solid 的浏览器构建，不是服务端构建（去掉
   `module-solid` 后解析条件可能变了），在测试里断言一次 store 的响应性。
2. 按 Solid 2 写法重写那 8 个文件（§2）。原则：**持久化用这次操作手里已有的完整数据，不从刚写入的 store 里再读一遍**；
   不在业务逻辑的两次写入之间插 `flush()` 来凑测试，`flush()` 只出现在测试的断言之前。
   → 验证：§4.3 的行为回归测试全部通过，未经说明不能改测试；`pnpm check`、`pnpm test`、`pnpm test:e2e` 通过；
   dev 构建跑一遍 E2E，Solid 2 开发期诊断告警为 0。
3. 文档与声明：重写 AGENTS.md 的"Solid 写法"与三个示例（`createStore` 从 `solid-js` 导入、草稿式 setter、
   `<For keyed={false}>`、`onSettled`、双参数 `createEffect`、`Loading`），加一条"写入在微任务后才可读"，并指向
   `solid-js` 包内的 `CHEATSHEET.md`；代码规范白名单改为 `solid-js` 2、`@solidjs/web`、`@solidjs/vite-plugin`，删去 lucide；
   `docs/subsystems/sidepanel-chat.md` 里的 Solid API 名同步；运行 `node scripts/third-party-notices.mjs` 重新生成声明，
   用 `--check` 确认（CI 会跑这一项），连同锁文件一起提交。

合并条件（全部满足才合并）：

- `pnpm check`、`pnpm test`、`pnpm build`、`pnpm test:e2e`、`node scripts/third-party-notices.mjs --check` 通过。
- `pnpm bench` 门槛全部通过；§4.3 新加的展开场景不比基线差超过 20%；所有数字与基线一起写进 PR。
- `pnpm size` 在门槛内，侧边栏首屏 gz 与基线的差写进 PR。
- `pnpm bench:memory` 按 M0 计划变更记录（阶段 4 第 15 步）提出的容差判定：空闲增量 ≤ 40 MB；读页峰值增量
  ≤ 200 MB；开关 20 次后扩展进程 GC 后 JS 堆增量 ≤ 1 MB，文档数、页面 DOM 节点与事件监听不增，高亮为 0；
  进程级残留只报数。

任一条件不满足：不合并，`main` 保持 Solid 1，由 owner 决定是继续优化还是推迟迁移。不放宽门槛，也不在未经同意的
情况下改变既定方向。

合并后：M0 尚未执行的手动清单（例如[页面读取](../subsystems/page-reading.md)的手动清单）和商店提交包都以
Solid 2 构建为准；在此之前做过的手动检查要重做。

### 4.6 `ci: biome flags floating and misused promises`

不阻塞 M1。

- `biome.json` 的 `nursery` 加 `noFloatingPromises`、`noMisusedPromises`，级别 `error`。
- 现有 6 处（2026-12-20 扫描）逐个处理：设置页的异步初始化回调改为显式 `void` 并处理错误；测试里 5 处，该等的加
  `await`，有意不等的写 `void`。
- 某条规则误报时，在 PR 里写明并不开启那一条。

## 5. 另行处理的现有问题

检视中发现的、和迁移无关的问题，各自单独开 PR，先写能复现的测试，不混进迁移 PR：

| 问题 | 位置 | 状态 |
| --- | --- | --- |
| 保存设置时，如果读取已保存的配置失败，`previous` 变成 `null`，跨 origin 清 key 的判断被跳过；表单留空时又复用旧 key，旧服务商的 key 可能被保存给新服务商 | `apps/extension/src/platform/settings.ts` 的 `saveProvider`，`SettingsView.tsx` 的 `entered` | 已修复（9007375，先写测试在旧代码上复现，见 [M0 评测计划](2026-12-20-m0-eval-and-fixes.md) §4） |
| "删除全部对话"另建一个 `ChatStore` 清库，当前聊天实例的内存状态、进行中的流和延迟保存不会失效，旧消息可能被写回，下一次提问也可能带上已删除的历史 | `SettingsView.tsx` 的 `clearChats`，`chat-store.ts` 的 `put` | 已修复（c4fad0b，先写测试在旧代码上复现，见 [M0 评测计划](2026-12-20-m0-eval-and-fixes.md) §4） |
| 一问一答在同一毫秒生成时，`createdAt` 相同，按随机 `id` 排序可能把回答排在问题前面，影响 `turns()` 的配对 | `chat.ts` 的 `addMessage`，`chat-store.ts` 的 `open` | 已修复（62eb2c4，先写测试在旧代码上复现，见 [M0 评测计划](2026-12-20-m0-eval-and-fixes.md) §4） |
| 回答消息已加入、流还没开始（等 `deps.flows()` 的动态导入）时撤销站点授权，`endRun` 不知道这条消息，它在界面上一直是空的 streaming，库里也是 streaming（重开时才被修成 stopped）。Solid 1 版本同样如此，迁移时保持原样 | `chat.ts` 的 `runFlow`、`endRun` | 已修复（21cebe5，先写测试在旧代码上复现，见 [M0 评测计划](2026-12-20-m0-eval-and-fixes.md) §4） |

## 6. 实测记录

### §4.3 基线与 §4.5 Solid 2 的合并条件

本地：Windows 开发机，2026-12-20。Playwright 1.66 需要的 Chromium 1259 当时没下载完，本地的 bench、内存报告与 E2E
临时把 `executablePath` 指向已装的 Chromium 1243（153）跑，这个改动没有提交；Solid 1（05a74f2 加上 3cf869e 的计数修正）
与 Solid 2（3cf869e）在同一个浏览器上对比。门槛的绝对值以 CI 为准。

| 项 | Solid 1 | Solid 2 | 条件 |
| --- | --- | --- | --- |
| `pnpm size` 侧边栏首屏 | 38.43 kB gz | 54.37 kB gz | 门槛 200 kB，通过；增加 15.94 kB（+41%），是 Solid 2 运行时（`@solidjs/signals` 与 `@solidjs/web`） |
| 冷启动 P95（`--repeat 3`） | 27.2 / 20.3 / 19.5 ms | 20.6 / 20.7 / 20.3 ms | 300 ms，通过 |
| 输入到绘制 P95，四个门槛场景 | 每次都是 16 ms | 16 ms，个别场景个别轮次 24 ms | 50 ms，通过 |
| 展开 500 条后打字（只报数） | 16 ms，长任务 0 | 16 ms，长任务 0 | 不差于基线 20%，通过（0%） |
| 侧边栏长任务 | 0 | 0 | 0，通过 |
| 读页 P95（中文 / Array 页） | 5.0–7.2 / 27.3–31.8 ms | 5.3–5.9 / 22.5–24.5 ms | 中文页 150 ms，通过 |
| 高亮注入 P95 | 2.3–2.6 ms | 2.4–2.9 ms | 50 ms，通过 |
| `bench:memory`（3 轮）空闲增量 | 19.4 / 27.7 / 21.6 MB | 18.7 / 30.4 / 32.5 MB | ≤ 40 MB，通过 |
| 读页峰值增量 | 136.7 / 144.3 / 139.9 MB | 135.9 / 152.6 / 146.2 MB | ≤ 200 MB，通过 |
| 开关 20 次后扩展进程 GC 后 JS 堆 | 1.9 → 1.4 MB | 2.2 → 1.6 MB | 增量 ≤ 1 MB，通过（下降） |
| 文档数 / 页面节点 / 监听 / 高亮 | 4 → 2 / 557 / 0 / 0 | 4 → 2 / 557 / 0 / 0 | 不增、高亮 0，通过 |

- 进程级"开关后比空闲高"两边都在 108–115 MB，按 M0 的结论只报数。`bench:memory` 的开关打开的是普通标签页，不是真实侧栏。
- `--self-test`（Solid 2，本地）：输入 80 ms、长任务 200、读页 165.8 ms 三项都被抓到。
- Solid 2 的 dev 构建（临时给插件传 `dev: true`，产物里有诊断代码）跑完整 E2E：13 条通过，扩展页面控制台的 warning / error 为 0。
  先在入口里临时写一条 `console.warn` 确认收集有效（被收到 4 次），再撤回。
- CI（GitHub Linux runner，Chromium 1259）：
  - ddc072b：notices、check、test、build、size、E2E（13 条）通过；bench 因 §4.3 的到达计数按 `keydown` 数、中文字符不产生
    按键事件而误判"未测得"，3cf869e 修正。
  - 3cf869e：全部通过。冷启动 P95 41.6 ms，输入到绘制 P95 24 ms，侧边栏长任务 0，读页 8.9 ms，高亮 3.8 ms，外发 0；
    展开场景 P95 16 ms、长任务 1（只报数，CI 上没有 Solid 1 的同场景基线）。自检三项都被抓到。
  - 对照：迁移前的 48b7868（Solid 1）在 CI 上 bench 失败于"侧边栏长任务 1"（长 Markdown 回答场景，M0 就处在边界上）。
- 合并方式偏离 §4：owner 2026-12-20 要求直接提交到 `main` 并推送，没有走 PR 与独立检视；合并时 E2E 与 bench 尚未在 Solid 2 上跑过，
  上面的结果是推送之后补的。

### §4.4 TypeScript 7

Windows 开发机，Node 24.14.1，2026-12-20，`ci/typescript-7` 分支：

- 只跑类型检查（`tsc -b --noEmit --force`，两次）：TypeScript 6.0.3 为 3157 / 3128 ms，TypeScript 7.1.2 为 346 / 364 ms，都是 0 个错误。
- 完整 `pnpm check`（类型检查加 `--force`，两次）：迁移前 4909 / 5007 ms，迁移后 3326 / 3105 ms。
- 在 `packages/llm/src/types.ts` 写入 `const broken: number = "x"`，`pnpm check` 以 TS2322 失败；把 `ChatView.tsx` 的
  `FallbackNote` 改成解构 props，`pnpm check` 报 `solid/no-destructure`。
- `pnpm size`：新旧 `.size-limit.mjs` 在同一个构建产物上的输出逐行相同（首屏 38.43 kB gz）。
- 注意：`typescript7` 的 `bin/tsc` 会占用 `node_modules/.bin/tsc`，`pnpm exec tsc` 现在也是 7；`require("typescript")` 仍是 6.0.3，
  typescript-eslint 用的是它。
- CI（GitHub Linux runner）上 `Run pnpm check` 一步：迁移前 10 s（48b7868），迁移后 4 s（3cf869e）。

## 参考

- Read Frog：`references/read-frog/src/entrypoints/background/chat/turn.ts`（单步 `streamText`）、`runs.ts`（运行期保活）。
- Solid 2：`solid-js@2.0.5` 包内的 `CHEATSHEET.md` 与 `skills/solid-2.0`；迁移指南在 solidjs/solid 仓库的
  `documentation/solid-2.0/MIGRATION.md`。
- 版本、peer 范围与包内导入来自 2026-12-20 对 npm registry 与已发布 tarball 的检查。

## 未决问题

| 问题 | 出处 | 谁来定 |
| --- | --- | --- |
| typescript-eslint 支持 TS 7 后删掉 TS 6 与别名 | §4.4 | 编码 agent 发现后提 PR，owner 同意 |
| §4.3 新加的展开场景是否在迁移后成为正式门槛，阈值多少 | §4.3 | owner，依据 §6 |

## 变更记录

| 日期 | 改了什么 | 谁同意 |
| --- | --- | --- |
| 2026-12-20 | 初稿。Solid 2 与 TypeScript 7 在 M1 前迁移由 owner 当日确认 | owner（Solid 2、TS 7）；其余待确认 |
| 2026-12-20 | 自查后精简：TS 7 改用别名依赖；会话分页移出；删去 AI SDK 升级、Kobalte 对比、`pnpm analyze`；白名单随代码改 | 待 owner 确认 |
| 2026-12-20 | 采纳 gpt 检视（sess_52c67d77）：更正"分页漏做"和"变更记录为空"两处事实错误；删去 Dexie 对比；Agent Runtime 只定约束；基线前先修测量盲点并补持久化终态的回归测试；ESLint 覆盖 `.ts`；第三方声明走 `--check`；统一回退口径；内存按 M0 容差判定；恢复 Biome 异步规则一步。新增 §2"重写还是就地迁移"与 §5 另行处理的现有问题 | 待 owner 确认 |
| 2026-12-20 | 存储决定补上 idb 与 Dexie 的实测体积；`.size-limit.mjs` 改用 Vite 的 `parseAst`，TS 6 只留给 typescript-eslint | 待 owner 确认 |
| 2026-12-20 | owner 要求按本文开始实施，§1 原标"待确认"的各项随之同意，状态改为 in-progress。分支按 §4 顺序叠放：`chore/ignore-references`（§4.1）、`docs/stack-review`（本文与 §4.2）、`bench/migration-baseline`（§4.3）、`ci/typescript-7`（§4.4）、`sidepanel/solid-2`（§4.5）、`ci/biome-promises`（§4.6） | owner |
| 2026-12-20 | §4.1–§4.6 全部完成。owner 要求直接提交到 `main` 并推送（ddc072b），不走 PR；推送后补跑 E2E、bench、内存报告与 dev 构建诊断，修正 bench 的到达计数（3cf869e），§4.5 的合并条件全部满足，结果写进 §6。§5 加一条迁移中发现的现有问题。状态改为 done | owner（直接推送 main） |
