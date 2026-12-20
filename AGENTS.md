# 给编码 agent 的说明

sidesloth 是开源的浏览器侧边栏 agent 扩展（Chrome / Edge，MV3，WXT + SolidJS）：
在用户自己已登录的浏览器里读网页、看视频字幕、整理数据、调研 API、做网页自动化。
最高优先级的非功能要求是**速度快、内存省、绝对流畅不卡**，功能可以克制。

当前处于 **M0 收尾**：[M0 计划](docs/plans/2026-12-16-m0-code-structure.md)的 17 个提交已完成（读页与高亮、
BYOK 模型配置、带引用的总结问答、会话恢复、性能门槛、评测）。还差的验收项：商店未公开安装（等开发者账号）、
真实模型评测（等 key）、Chrome / Edge 真实点击的手动清单。不做 M1 及以后的内容。

## 开工前读

1. [开发工作流](docs/workflow.md)：从计划到合并的每一步，以及谁做什么。
2. [计划](docs/plans/README.md)：当前生效的是
   [v1 整体设计](docs/plans/2026-12-16-v1-design.md)。实现要偏离计划时，先改计划并经
   owner 同意，再改代码。
3. 要改的子系统的[设计参考](docs/subsystems/README.md)，并核对它链接的源码。准备或检视
   PR 时，按同一页的文档同步、语义变更描述和检视规则做。
4. [代码规范](docs/code-standards.md)：写改动和检视改动都按它来。
5. [LESSONS.md](LESSONS.md)：近期合并的工作哪里做错了，以及本可以拦住它的规则。
6. 检视社区 PR 之前读[贡献者](docs/contributors.md)：哪些情况先停下检视，哪些直接关闭。

## 硬约束

下面任何一条被破坏，PR 都不合并。细则和检视要点在[代码规范](docs/code-standards.md)。

- **商店政策**：不加载、不执行远程代码。所有扩展代码打包进产物；不用 `eval`、
  `new Function`、字符串形式的 `setTimeout`。模型生成的 JS 只能走 `chrome.userScripts`，
  核心流程不依赖它。
- **不声明 `debugger` 权限**（它不能放进 `optional_permissions`，会触发高危安装提示）。
  API 逆向用导入的脱敏 HAR。manifest 的任何权限变化都要 owner 同意。
- **隐私**：只做 BYOK，无后端、无计费、无遥测。网络请求只发往用户配置的模型服务商和
  用户正在处理的站点。key 存 `chrome.storage.local`，不同步，可选口令加密。
- **性能**：manifest 不声明全站 content script，用户打开侧边栏或发起任务时才用
  `chrome.scripting` 注入；不用时 0 注入、0 轮询。门槛见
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
| `packages/core` | 固定流程：总结、问答（以后加 agent 循环、字幕问答、批处理） |
| `packages/perception` | 感知层：读模式（正文提取、分块、锚点、高亮）；以后加操作模式与变化上报 |
| `packages/actions` | 动作层（M2 起建）：DOM 合成事件、`fill_form`、`extract(schema)`、`find` |
| `packages/batch` | 本地批处理引擎（M3 起建）：分页、去重、校验 |
| `packages/adapters` | 站点适配器（M1 起建）：YouTube、B 站、GitHub 等 |
| `packages/llm` | 模型网关：provider、主模型 / 便宜模型、缓存友好的系统提示 |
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
| `pnpm bench` | 性能门槛：冷启动、输入到绘制（空闲、500 与 1000 条消息、长 Markdown 回答）、长任务、读页与高亮注入；带故障构建自检 |
| `pnpm bench:memory` | 内存与残留报告（只出报告，不进 CI） |
| `pnpm eval` | 网页问答评测（Node 里跑，真实模型或回放，不进 CI） |

脚本名是 M0 要实现的约定；改名时同步本表和[代码规范](docs/code-standards.md#验收标准)。

## Solid 写法

侧边栏用 SolidJS 1.x。Solid 的组件函数**只运行一次**，响应性来自读取 signal / props 的
位置，React 的习惯在这里会悄悄失效。M0 起 eslint-plugin-solid 的规则把下面能机械检查的
几条设为 error。

必须：

- props 通过 `props.x` 读取。要拆分用 `splitProps`，要默认值用 `mergeProps`。
- 条件渲染用 `<Show>` / `<Switch>` / `<Match>`，列表用 `<For>`（按引用）或 `<Index>`
  （按位置）。长列表（会超过一屏的）要虚拟化。
- 派生值写成函数 `const x = () => ...` 或 `createMemo`；不要用 effect 去同步另一个 signal。
- 副作用放 `createEffect` / `onMount`，清理放 `onCleanup`：观察器、定时器、端口、监听器
  都在这里撤销。侧边栏的监听与销毁交给 Solid 的所有权树，不手写 DOM 管理。
- 异步结果写回前先确认它还属于当前会话 / 当前运行（见下面的流式文本示例）；切换会话和
  取消之后的迟到消息要有测试。
- 流式文字合并后每帧最多刷新一次。

禁止：

- 解构 props（`({ title }) =>` 或 `const { title } = props`）：解构那一刻就丢了响应性。
- 组件内提前 `return`（`if (!props.x) return null`）：组件不会重跑，这个分支永远停在第一次的结果。
- `array.map` 渲染列表、`className`、`useState` / `useEffect` 之类 React 写法，以及任何
  React 生态的库。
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
import { createSignal, onCleanup } from "solid-js";

// 每次 start() 开一个新的运行号；切换会话或取消后，旧运行的迟到片段被丢弃。
// 片段先攒在 pending 里，每帧最多写一次 signal。
export function createStreamText() {
  const [text, setText] = createSignal("");
  let pending = "";
  let frame = 0;
  let run = 0;

  const flush = () => {
    frame = 0;
    const chunk = pending;
    pending = "";
    setText((t) => t + chunk);
  };
  const stop = () => {
    run += 1;
    pending = "";
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const start = () => {
    stop();
    setText("");
    return run;
  };
  const push = (id: number, chunk: string) => {
    if (id !== run) return;
    pending += chunk;
    if (!frame) frame = requestAnimationFrame(flush);
  };

  onCleanup(stop);
  return { text, start, push, stop };
}
```

### 示例：表单

```tsx
import { Show, type Component } from "solid-js";
import { createStore } from "solid-js/store";

type Profile = { name: string; email: string };

// 以 initial 开头的 prop 只在创建时读一次，这是有意的。
export const ProfileForm: Component<{
  initialProfile: Profile;
  onSave: (p: Profile) => void;
}> = (props) => {
  const [form, setForm] = createStore<Profile>({ ...props.initialProfile });
  const invalid = () => form.name.trim() === "";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid()) props.onSave({ ...form });
      }}
    >
      <input value={form.name} onInput={(e) => setForm("name", e.currentTarget.value)} />
      <input value={form.email} onInput={(e) => setForm("email", e.currentTarget.value)} />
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
