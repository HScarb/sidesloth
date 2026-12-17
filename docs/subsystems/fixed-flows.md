# 固定流程

给一份或几份读页快照和一个 `Llm`，产出带引用的流式 Markdown 和每次模型调用的记录。总结和问答都不进 agent 循环，
也不碰浏览器 API；侧边栏和 Node 里的评测都直接调用它们。

## 事实来源

输入是 [PageDoc](../../packages/perception/src/types.ts)（只用类型）与
[Llm](../../packages/llm/src/types.ts)。一次运行里所有预算、检索、生成、引用校验都用传入的同一份快照，
[Citation](../../packages/core/src/types.ts) 带上它的 `snapshotId`、块 id、锚点和约 200 字符的摘录。

## 运行路径

- [summarize](../../packages/core/src/summarize.ts)：第一个事件是 `sources`（全部块）。整篇加系统提示和
  1500 token 输出预留在 24k 预算内（[budget](../../packages/core/src/budget.ts)：CJK 字符 1 token，其余 4 字符 1 token）
  就一次 `main` 调用；超出时按顶层章节把块打包成组（当前组过半且换章节时另起），`cheap` 档两组并发、每组最多 600
  输出 token，出 `progress` 事件，再用 `main` 档合并。只有合并那次的文字流给读者。
- [ask](../../packages/core/src/ask.ts)：`docs` 是数组（多个页面一起问，编号跨页面唯一；M0 界面只传当前页）。
  历史最多占预算的三分之一，超出时从最早的轮次丢起。页面放得下就整份放进第一条 user 消息，追问时这条消息不变，
  利于服务商复用前缀缓存；放不下就用 [retrieval](../../packages/core/src/retrieval.ts)：MiniSearch（BM25，标题加权 2）
  `addAllAsync` 分批建索引，用上一轮问题加本轮问题检索（省略主语的追问也能找到上一轮的主题），取前 6 个命中及其
  同页前后邻块，按排名装进预算，再按页面顺序排列。[tokenize](../../packages/core/src/tokenize.ts) 把拉丁文切成
  小写词，CJK 切成单字加二元组，单字查询也能命中。`sources` 只含这次放进上下文的块。
- [引用](../../packages/core/src/citations.ts)：一次运行开始时给每个块一个全局编号，组内用自己块的全局编号，所以
  跨组不冲突。流式改写 `[n]`、`[n, m]` 为 `[n](cite:n)`，标记被拆在两次增量之间时先缓冲；不在 `sources` 里的编号原样
  留下并计入 `invalidCitations`。
- [提示词](../../packages/core/src/prompts.ts)固定不变，页面内容放在 `<page>` 里，系统提示声明其中的指令一律不执行；
  页面文字里的 `<page` / `</page` 会被拆开，关不掉这个围栏。

## 状态与生命周期

最后一个事件一定是 `end`：`outcome`、`error`、`finish`、本次全部调用记录（含失败与取消）、无效引用数。
`signal` 中止时进行中的分组请求一起中止，以 `cancelled` 结束、之后没有文字。一组失败就中止其余组，以该组的错误
`failed` 结束，记录里保留失败那次的用量。

## 约束

`core` 对 `perception` 只 `import type`，提取器不会进侧边栏。整篇放进上下文的阈值 24k 与模型无关，M1 再按模型配置。

## 验证

`pnpm test` 跑 [ask.test.ts](../../packages/core/src/ask.test.ts)：整页时追问的第一条消息不变、多页编号唯一、
长中文页单字查询命中、省略主语的追问找回上一轮主题且长历史下不超预算、取消；[tokenize.test.ts](../../packages/core/src/tokenize.test.ts)；
以及 [summarize.test.ts](../../packages/core/src/summarize.test.ts)，用 `createFakeLlm` 记录提示、回放回答：
短文一次调用且页面在围栏里、跨增量与列表引用改写、编造引用计数、围栏不能被关、长文分组编号唯一且首尾章都在、
每次请求不超预算、进度单调、两组并发时取消、一组失败。
