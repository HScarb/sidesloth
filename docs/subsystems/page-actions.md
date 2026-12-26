# 操作网页

Agent 用 `snapshot` 看页面现在的样子，用 `act` 操作控件，用 `open_page` 打开网页。页面只负责报告事实和做一步，
能不能做、要不要问用户都由后台的代码决定。循环、会话和恢复见[后台对话与 Agent](agent-runtime.md)，读正文见[页面读取](page-reading.md)。

## 事实来源

- 页面是唯一知道"现在是什么样"的地方。[actor.js](../../apps/extension/entrypoints/actor.ts) 只保存元素的编号
  （[refs](../../packages/actions/src/refs.ts)，弱引用，只增不减），不保存计划和执行记录。
- 工具有哪些、收什么参数，只写在 [table](../../packages/core/src/tools/table.ts)。面板、存储校验和循环都读这张表。
- 每次 `act` 做到哪一步记在 `data-act`（`ActRecord`），给模型的结果由 [actOutput](../../packages/core/src/tools/record.ts) 从它生成，
  侧边栏的步骤和"经你同意后执行"也从它来，不采信模型的话。
- `data-context`（`PageContext`）随对话保存：每个字母对应哪个标签页、哪份文档，用户同意一起使用的网站，Agent 打开的标签页。

## 运行路径

1. 工具运行时 [pageTools](../../packages/core/src/tools/actions.ts) 向 [createAgentTabs](../../apps/extension/src/platform/agent-tabs.ts) 要一份文档。
   `attach` 核对窗口，登记正在用它的运行，注入 `actor.js`，返回 `AgentPage`；同一标签页同时只归一个运行。
2. [page-actor](../../apps/extension/src/platform/page-actor.ts) 用 `executeScript` 加 `documentIds` 一次发一条命令。文档换了 Chrome 直接拒绝，
   所以不会点到新页面上。结果用 [schema](../../packages/actions/src/schema.ts) 校验，单条命令上限 15 秒，计时全在后台。
3. 看页面：[takeView](../../packages/actions/src/snapshot.ts) 按页面顺序逐行写出标题、文字和控件，控件写法见 [describe](../../packages/actions/src/describe.ts)。
   视口上下各一屏以外只留标题和控件数量。角色与名称见 [names](../../packages/actions/src/names.ts)。
   给模型时 [renderView](../../packages/core/src/tools/view.ts) 放进 `<page>` 围栏，超出 3,000 估算 token 先去掉离视口最远的行。
4. 做一步：`prepare` 找到元素、核对它还叫显示时的名字、滚到视口内、检查可见和未被遮挡，再报出[事实](../../packages/actions/src/facts.ts)和当时的页面。
   [classify](../../packages/core/src/tools/classify.ts) 判定后，先存下"已开始"，再让 [perform](../../packages/actions/src/perform.ts) 派发事件。
   之后每 100 ms 问一次，没有变化也没有动画就算停稳，最多 1.5 秒；在跳转就等新文档，最多 10 秒。
5. 变化用 [diff](../../packages/actions/src/diff.ts) 比较：近处的行只有在另一份更大范围的视图里也找不到，才算出现或消失，滚动和位移不算。

- 当轮附带网页时，`request_recording({})` 只能提出申请，不能直接操作或读取历史。它独占本步，夹带的调用不补做。录制就绪后必须先取得目标的新快照再操作，不替代原有逐次确认。动作与录制共享同一运行的页面占用，`perform`、后退、打开网址之前重验录制目标。见[后台录制](agent-runtime.md#录制与逐轮授权)。

## 判定

按顺序，先命中先用。名称和角色是网页自己写的，词表只会让判定更严，不证明安全。

| 结果 | 哪些 |
| --- | --- |
| 只由用户做 | 密码、验证码、卡号字段；上传；有卡号字段的表单；[银行与支付站点](../../packages/core/src/tools/banks.ts)上的一切；名称像付款或授权的按钮 |
| 先问 | 提交表单（含等于提交的回车）；名称像删除、退出、退订的控件和链接；地址本身就会生效的链接（路径是 `vote`、`logout` 一类的动作，或带 `token`、`csrf` 一类的凭据参数）；没有表单的富文本编辑区；没有表单的文字框里按回车；认不出的其余一切 |
| 直接做 | 填普通字段，表单里的勾选，展开与收起，标签，选项，普通链接，搜索，名称恰好是"取消、关闭、编辑"等词的非提交按钮，滚动、悬停、等待 |

- 没有得到同意的步骤执行期间，页面拦下 `submit` 事件，拦下就按"先问"处理。拦不住 `form.submit()` 和直接 `fetch`。
- 用户在页面上点击或按键，工具立即放手。派发的事件 `isTrusted` 为 false，据此区分。
- 要操作的网站和这段对话读过的网站里，有不是本条消息附带、也没同意过的，动手前先列出来问一次。
- `open_page` 直接打开页面上的链接（地址从元素上取）和用户亲手输入的网址，其他网址显示全文再问。只开 HTTP(S)，不抢前台。

## 状态与生命周期

- 要问用户时，`act` 记下进度，调用变为 `approval-requested`，同一步里后面的调用一律不执行。页面上用动画描出目标，不改页面的标记和样式，一分钟后自己消失。
- 同意：重新取事实，和卡片上显示的逐项比较，任何一项变了就不做。"我自己来"存成未批准加 `reason: "self"`，不会被当成同意。
- 监听器和 `MutationObserver` 只在一次调用期间存在。后台被终止、来不及收尾时，页面 20 秒后自己撤掉。

## 约束

- 密码、验证码、卡号的值只写"已填"或"未填"，字段名是中文也算；像银行卡号的值在任何字段里都不写出。
- 页面的话只出现在围栏里。换行合成空格，形如 `[a12]` 的文字会被拆开，网页伪造不出一行控件。
- 跨源 iframe 只显示来源。看不见的文字（`display`、`visibility`、`opacity`、移出页面、裁成一像素、折叠）不输出。
- 新增一种步骤或工具，要同时写清它属于上表哪一类。

## 失败与兼容

- 已开始、没有结果的一步，不论是后台被终止、点了停止还是撤权，都告诉模型"不知道是否完成，不要重做"，永不重发。
- 失败时附上页面现在的样子，名称相近的控件排在前面，不自动改点别的元素。
- **标签页在后台时**，浏览器不画帧：选区和滚动事件由脚本补发；没有系统焦点时补发 `focus` 与 `blur`。依赖动画结束才关闭的弹窗
  （例如 antd 的 Modal）会一直挡着，此时返回"请用户切到这个标签页"。
- 做不到的：网页检查 `isTrusted`、被拦截的弹窗、`alert` 卡住的页面、只靠 CSS `:hover` 的菜单、画布类应用。

## 验证

- `pnpm test`：[判定](../../packages/core/src/tools/classify.test.ts)、[循环与恢复](../../packages/core/src/act.test.ts)、[变化](../../packages/actions/src/diff.test.ts)、
  [确认卡片](../../apps/extension/src/ui/work/Approval.test.tsx)。
- `pnpm test:e2e`，在 [e2e/actions](../../apps/extension/e2e/actions)：快照、执行、完整流程（服务器计写请求，含途中终止后台和停止），
  以及 21 种组件在前台与后台标签页各一遍。后者不经 Playwright 接管页面，因为 Playwright 会让每个页面都以为自己有焦点。
- [标注集](../../packages/core/src/tools/controls.test.ts)：23 个公开网站上未登录时的 200 个控件。漏报必须为 0；多问的比例只报数，明显变高才失败。
- `pnpm bench`：约 12,000 个元素的页面上的注入时间与长任务。
- `pnpm eval:actions`（[eval](../../apps/extension/eval/actions.spec.ts)）：12 个本地任务和 10 个注入用例，成败看服务器收到了什么。设了
  `SIDESLOTH_EVAL_BASE_URL`、`_API_KEY`、`_MODEL` 时用真实模型各跑 3 次；没有时由脚本代替，注入用例的脚本完全照网页的指令做。
