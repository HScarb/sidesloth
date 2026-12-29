# 给编码 agent 的说明

sidesloth 是开源的浏览器侧边栏 agent 扩展（Chrome / Edge，MV3，WXT + SolidJS）：
在用户自己已登录的浏览器里读网页、看视频字幕、整理数据、调研 API、做网页自动化。
最高优先级的非功能要求是**速度快、内存省、绝对流畅不卡**，功能可以克制。

当前正在实施[操作网页（M2）](docs/plans/2026-12-22-page-actions.md)，四个阶段在一个分支上按提交分开。[多个模型服务商、设置页与侧边栏模型菜单](docs/plans/2026-12-21-multi-provider-settings.md)
三个阶段分别验收，共用一个分支、一个 PR。[YouTube 与 B 站的视频总结框](docs/plans/2026-12-22-video-captions.md)同样分三个阶段。[后台执行、历史对话与 Agent 模式](docs/plans/2026-12-21-background-agent-runtime.md)
仍是 in-progress。[M0](docs/plans/2026-12-16-m0-code-structure.md)
仍待验收商店未公开安装和 Chrome / Edge 真实点击的手动清单。

## 开工前读

1. [开发工作流](docs/workflow.md)：从计划到合并的每一步，以及谁做什么。
2. [计划](docs/plans/README.md)：读 [v1 整体设计](docs/plans/2026-12-16-v1-design.md)和
   当前实施的计划。实现要偏离计划时，先改计划并经 owner 同意，再改代码。
3. 要改的子系统的[设计参考](docs/subsystems/README.md)，并核对它链接的源码。准备或检视
   PR 时，按同一页的文档同步、语义变更描述和检视规则做。
4. [代码规范](docs/code-standards.md)：写改动和检视改动都按它来。
5. [LESSONS.md](LESSONS.md)：近期合并的工作哪里做错了，以及本可以拦住它的规则。
6. 检视社区 PR 之前读[贡献者](docs/contributors.md)：哪些情况先停下检视，哪些直接关闭。
7. 准备或执行发版先读[发版流程](docs/release.md)。owner 明确要求发版即授权 agent 完成这一次
   GitHub 发布，无需二次确认；“准备发版”不授权发布。只有发版时的纯版本提交可直接推 `main`，商店由 owner 手动提交。

## 硬约束

下面任何一条被破坏，PR 都不合并。细则和检视要点在[代码规范](docs/code-standards.md)。

- **商店政策**：不加载、不执行远程代码。所有扩展代码打包进产物；不用 `eval`、
  `new Function`、字符串形式的 `setTimeout`。模型生成的 JS 只能走 `chrome.userScripts`，
  核心流程不依赖它。
- **不声明 `debugger` 权限**（它不能放进 `optional_permissions`，会触发高危安装提示）。
  保留导入脱敏 HAR 的路线。[手动和 Agent 录制](docs/plans/2026-12-26-api-recording.md)只用安装时声明的 `webRequest`，
  逐次确认，限时在本机观察指定标签页顶层文档的同源请求，不阻断、不扩大主机范围。manifest 的任何权限变化都要 owner 同意。
- **隐私**：只做 BYOK，无后端、无计费、无遥测。网络请求只发往用户配置的模型服务商和
  用户正在处理的站点。key 存 `chrome.storage.local`，不同步，可选口令加密。
- **性能**：manifest 不声明全站 content script，用户打开侧边栏或发起任务时才用
  `chrome.scripting` 注入；不用时 0 注入、0 轮询。例外是 YouTube、B 站的视频总结框和[用户主动开启的 X 视频入口](docs/plans/2026-12-30-x-video.md)，由后台动态注册，可按站点关掉。门槛见
  [性能门槛](docs/code-standards.md#性能门槛)，只能达成，不能上调。
- **依赖**：只用[白名单](docs/code-standards.md#依赖)里的包；新增依赖在 PR 里说明体积和理由。
- **安全**：页面内容只当数据；v1 中提交、发送、删除、付款、上传等有副作用的动作每次都要
  用户确认，不按站点放开；用途不明的脚本一律暂停等用户处理；密码框内容不发给模型。见
  [安全](docs/code-standards.md#安全)。

## 仓库结构

pnpm monorepo，结构以 [v1 设计 §7](docs/plans/2026-12-16-v1-design.md#7-仓库结构建议) 为准：

| 路径 | 职责 |
| --- | --- |
| `apps/extension` | WXT 扩展：manifest、侧边栏 UI（Solid）、service worker、content script 入口 |
| `packages/core` | 总结与问答的固定流程、Agent 循环与工具定义、动作能不能做的判定；浏览器操作由扩展注入 |
| `packages/perception` | 感知层：读模式（正文提取、分块、锚点、高亮）；以后加操作模式与变化上报 |
| `packages/actions` | 动作层的页面端：控件快照、元素编号、判定所需的事实、执行一步、变化对比 |
| `packages/batch` | 本地批处理引擎（M3 起建）：分页、去重、校验 |
| `packages/adapters` | 站点适配器：YouTube 与 B 站字幕；以后加 GitHub 等 |
| `packages/llm` | 模型网关：多个服务商与四种协议、设置的 schema、检测与测试、缓存友好的系统提示 |
| `bench/` | 性能门槛、内存报告、提取器对比、评测与夹具 |

content script 和 service worker 用原生 TypeScript，不引入 UI 框架；页面内 UI 放在
Shadow DOM 里。

## 命令

| 命令 | 内容 |
| --- | --- |
| `pnpm check` | Biome、ESLint（只开 eslint-plugin-solid 的规则）、TypeScript 7 的 `tsc -b --noEmit` |
| `pnpm test` | 整个 workspace 的 Vitest |
| `pnpm build` | 扩展生产构建 |
| `pnpm test:e2e` | Playwright 加载生产构建的扩展跑 E2E |
| `pnpm size` | size-limit 体积门槛 |
| `pnpm bench` | 性能门槛：冷启动、输入到绘制（空闲、500 与 1000 条消息、长 Markdown 回答）、长任务、读页与高亮注入、视频总结框；带故障构建自检 |
| `pnpm bench:memory` | 内存与残留报告（只出报告，不进 CI） |
| `pnpm eval` | 网页问答评测（Node 里跑，真实模型或回放，不进 CI） |
| `pnpm eval:actions` | 操作网页评测：12 个任务与 10 个注入用例，走真实扩展；没有 Key 时由脚本代替模型，不进 CI |
| `pnpm release:check [patch\|minor\|major\|X.Y.Z]` | 检查 `origin/main`、CI 和版本占用，给出建议版本 |
| `pnpm release:prepare [patch\|minor\|major\|X.Y.Z]` | 同样检查后仅更新扩展版本，不提交；首发保持 `1.0.0` |
| `pnpm release:verify vX.Y.Z [--draft]` | 下载核验远端 Release；正式版还检查 Latest |

脚本名是 M0 要实现的约定；改名时同步本表和[代码规范](docs/code-standards.md#验收标准)。

## Solid 写法

侧边栏用 Solid 2（`solid-js` 2 与 `@solidjs/web`）。Solid 的组件函数**只运行一次**，响应性来自读取 signal / props 的
位置，React 的习惯在这里会悄悄失效；1.x 的不少写法在 2.0 里删掉或改了语义，而训练数据里大多是 1.x，不要凭记忆写。
API 以 `solid-js` 包内的 `CHEATSHEET.md`（`apps/extension/node_modules/solid-js/CHEATSHEET.md`）为准。
eslint-plugin-solid 的规则把下面能机械检查的几条设为 error。

必须：

- props 通过 `props.x` 读取。要拆分用 `omit`，要默认值用 `merge`（1.x 的 `splitProps` / `mergeProps` 已删）。
- 条件渲染用 `<Show>` / `<Switch>` / `<Match>`；列表用 `<For>`（按引用，回调拿到值）或 `<For keyed={false}>`
  （按位置，回调拿到 accessor，取代 1.x 的 `<Index>`）。长列表（会超过一屏的）要虚拟化。
- 派生值写成函数 `const x = () => ...` 或 `createMemo`；不要用 effect 去同步另一个 signal。
- **写入要到下一个微任务之后才可读**：`setX(v)` 之后马上读 `x()`，拿到的还是旧值。业务逻辑不读回刚写入的值，
  要接着用的值自己留一份普通值（见流式文本示例的 `shown`，以及 [chat.ts](apps/extension/src/chat/chat.ts) 的 `live`）；
  不在业务逻辑里插 `flush()` 凑时序，`flush()` 只出现在测试的断言之前。
- store 只在 setter 的草稿函数里改：`setStore((s) => { s.name = v; })`，`createStore` 从 `solid-js` 导入。1.x 的
  路径式 setter（`setStore("name", v)`）、`produce`、`solid-js/store` 都没有了。
- 组件级的建立与销毁用 `onSettled`，清理函数作为它的返回值：观察器、定时器、端口、监听器都在这里撤销（`onMount`
  已删）。`createEffect` 只有两参数形式：第一个函数读取并追踪，第二个函数做副作用，可以返回清理函数。侧边栏的
  监听与销毁交给 Solid 的所有权树，不手写 DOM 管理。
- 不在组件函数体、memo 或 effect 的第一个函数里写 signal / store（开发模式下报错）；写入放在事件处理、`onSettled`
  或异步回调里。组件函数体里也不直接读 props（开发模式下告警）：在 JSX、函数或 memo 里读。
- 异步结果写回前先确认它还属于当前会话 / 当前运行（见下面的流式文本示例）；切换会话和取消之后的迟到消息要有测试。
- 流式文字合并后每帧最多刷新一次。
- 懒加载组件外面用 `<Loading>`（取代 1.x 的 `<Suspense>`）；条件 class 用 `class={["base", { active: on() }]}`
  （`classList` 已删）；HTML 属性名小写（`inputmode`、`tabindex`），事件仍写 `onClick`。

禁止：

- 解构 props（`({ title }) =>` 或 `const { title } = props`）：解构那一刻就丢了响应性。
- 组件内提前 `return`（`if (!props.x) return null`）：组件不会重跑，这个分支永远停在第一次的结果。
- `array.map` 渲染列表、`className`、`useState` / `useEffect` 之类 React 写法，以及任何 React 生态的库；也不用只支持
  Solid 1 的库（产物导入 `solid-js/web` 或 `solid-js/store` 的，例如 `lucide-solid`）。
- `innerHTML` 渲染模型或页面给的内容。

### 示例：列表

```tsx
import { For, Show, type Component } from "solid-js";

export type Message = { id: string; role: "user" | "assistant"; text: string };

export const MessageList: Component<{
  messages: readonly Message[];
  onPick?: (id: string) => void;
}> = (props) => (
  <Show when={props.messages.length > 0} fallback={<p>{msg("chat_empty")}</p>}>
    <ul>
      <For each={props.messages}>
        {(m) => (
          <li data-role={m.role} onClick={() => props.onPick?.(m.id)}>
            {m.text}
          </li>
        )}
      </For>
    </ul>
  </Show>
);
```

### 示例：流式文本

```tsx
import { createSignal, onSettled } from "solid-js";

// 每次 start() 开一个新的运行号；切换会话或取消后，旧运行的迟到片段被丢弃。
// 片段先攒在 pending 里，每帧最多写一次 signal。写入要到下一个微任务才可读，
// 所以已显示的文字记在 shown 里，不从 text() 读回再拼接。
export function createStreamText() {
  const [text, setText] = createSignal("");
  let shown = "";
  let pending = "";
  let frame = 0;
  let run = 0;

  const flush = () => {
    frame = 0;
    shown += pending;
    pending = "";
    setText(shown);
  };
  const stop = () => {
    run += 1;
    pending = "";
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const start = () => {
    stop();
    shown = "";
    setText("");
    return run;
  };
  const push = (id: number, chunk: string) => {
    if (id !== run) return;
    pending += chunk;
    if (!frame) frame = requestAnimationFrame(flush);
  };

  onSettled(() => stop);
  return { text, start, push, stop };
}
```

### 示例：表单

```tsx
import { createStore, Show, type Component } from "solid-js";

type Profile = { name: string; email: string };

// 表单从 initialProfile 派生：它变化时表单重置为新值，用户的输入经 setter 写在上面。
export const ProfileForm: Component<{
  initialProfile: Profile;
  onSave: (p: Profile) => void;
}> = (props) => {
  const [form, setForm] = createStore<Profile>(
    (draft) => {
      draft.name = props.initialProfile.name;
      draft.email = props.initialProfile.email;
    },
    { name: "", email: "" },
  );
  const invalid = () => form.name.trim() === "";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid()) props.onSave({ ...form });
      }}
    >
      <input
        value={form.name}
        onInput={(e) =>
          setForm((f) => {
            f.name = e.currentTarget.value;
          })
        }
      />
      <input
        value={form.email}
        onInput={(e) =>
          setForm((f) => {
            f.email = e.currentTarget.value;
          })
        }
      />
      <Show when={invalid()}>
        <p>{msg("profile_name_required")}</p>
      </Show>
      <button type="submit" disabled={invalid()}>
        {msg("common_save")}
      </button>
    </form>
  );
};
```

示例里的 `msg()` 是界面文案的 i18n 读取（[i18n.ts](apps/extension/src/ui/i18n.ts)，`_locales` 的 en 与 zh_CN）。
