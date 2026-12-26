// Modified from ZCode ToolCallBlocks/{ToolSummaryRow,ToolLayout,renderers/fallback,QueuedSummaryContent}.tsx (Apache-2.0).
import type { ActStep, ChatMessage } from "@sidesloth/core";
import { type Component, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import { Icon } from "../Icon";
import { type MessageKey, msg } from "../i18n";
import { Arrow, createRolling, Following, Preview, Reasoning, ToolText } from "./Reasoning";
import { actionText, activeStep, pending, type Step, statistics, type Tool } from "./work";

export const Copy: Component<{ text: string; model?: string }> = (props) => {
  const label = () => (props.model === undefined ? "step_copy" : "copy_answer");
  const [result, setResult] = createSignal<MessageKey>();
  let copied = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const copy = async () => {
    const mine = ++copied;
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(props.text);
      if (mine !== copied) return;
      setResult("copied");
    } catch {
      if (mine !== copied) return;
      setResult("copy_failed");
    }
    timer = setTimeout(() => setResult(undefined), 1800);
  };
  onSettled(() => () => {
    copied++;
    clearTimeout(timer);
  });
  return (
    <div class="flex items-center gap-1.5 text-xs text-muted">
      <button
        type="button"
        class="icon-btn size-[26px]"
        title={msg(result() ?? label())}
        aria-label={msg(result() ?? label())}
        onClick={copy}
      >
        <Icon name={result() === "copied" ? "check" : "copy"} size={14} />
      </button>
      <span>{result() === "copy_failed" ? msg("copy_failed") : props.model}</span>
    </div>
  );
};

function detail(output: unknown, list: boolean) {
  if (typeof output !== "string" || !output) return msg("step_no_result");
  const text = output.replace(/^(.*?\n)?<page>\n?/, "$1").replace(/\n<\/page>$/, "");
  if (!list) return text;
  return text
    .split("\n")
    .map((line) => {
      try {
        const row: unknown = JSON.parse(line);
        if (
          row &&
          typeof row === "object" &&
          "title" in row &&
          typeof row.title === "string" &&
          "url" in row &&
          typeof row.url === "string"
        )
          return `${row.title}\n${row.url}`;
      } catch {
        return line;
      }
      return line;
    })
    .join("\n\n");
}

type Context = { chat: Chat; message: ChatMessage; live: boolean; running: boolean };
type CallProps = Context & { call: Tool; active: boolean };

const recordOf = (message: ChatMessage, { toolCallId }: Tool) =>
  message.parts.flatMap((part) =>
    part.type === "data-act" && part.data.toolCallId === toolCallId ? [part.data] : [],
  )[0];

/** The tools that see and change a page as it is now. */
function describeAction(call: Tool, active: boolean, { chat, message }: Context) {
  const input = (call.input ?? {}) as { to?: unknown; find?: unknown; tabId?: unknown };
  const textOf = (value: unknown) => (typeof value === "string" ? value : "");
  if (call.type === "tool-act")
    return {
      icon: "agent" as const,
      verb: msg(active ? "step_act" : "step_act_done"),
      main: (recordOf(message, call)?.steps ?? []).map(actionText).join(" · "),
    };
  if (call.type === "tool-open_page") {
    const to = textOf(input.to);
    // A ref means nothing to the reader.
    const main = /^[a-z]{1,2}\d+$/.test(to) ? "" : to;
    return { icon: "tabs" as const, verb: msg(active ? "step_open" : "step_open_done"), main };
  }
  if (call.type !== "tool-snapshot") return undefined;
  const docs = message.parts.flatMap((p) => (p.type === "data-context" ? p.data.docs : []));
  const { tabId } = input;
  const title = typeof tabId === "number" ? chat.tabTitle(message.id, tabId) : undefined;
  const seen = docs.findLast((doc) => tabId === undefined || doc.tabId === tabId);
  return {
    icon: "page" as const,
    verb: msg(active ? "step_look" : "step_look_done"),
    main: title || seen?.title || seen?.url || "",
    secondary: textOf(input.find),
  };
}

function describe(call: Tool, active: boolean, context: Context) {
  if (call.type === "tool-request_recording")
    return { icon: "agent" as const, verb: msg("step_request_recording"), main: "" };
  if (call.type === "tool-list_tabs")
    return {
      icon: "tabs" as const,
      verb: msg(active ? "step_list" : "step_list_done"),
      main: msg("step_tabs"),
    };
  const action = describeAction(call, active, context);
  if (action) return action;
  const input = call.input;
  const tabId =
    input && typeof input === "object" && "tabId" in input && typeof input.tabId === "number"
      ? input.tabId
      : undefined;
  const query =
    input && typeof input === "object" && "query" in input && typeof input.query === "string"
      ? input.query
      : "";
  const part =
    input && typeof input === "object" && "part" in input && typeof input.part === "number"
      ? msg("step_part", String(input.part))
      : tabId === undefined
        ? ""
        : msg("step_part", "1");
  let title = "";
  if (tabId !== undefined) {
    for (const record of context.message.parts) {
      if (record.type === "data-sources") {
        // The list runs through the conversation: the tab may have shown another page before.
        const source = record.data.findLast((page) => page.tabId === tabId);
        if (source) title = source.title || source.url;
      } else if (record.type === "data-approval" && record.data.toolCallId === call.toolCallId)
        title = record.data.title || record.data.url;
    }
    title ||= context.chat.tabTitle(context.message.id, tabId) || msg("step_tab", String(tabId));
  }
  return query
    ? {
        icon: "search" as const,
        verb: msg(active ? "step_search" : "step_search_done"),
        main: query,
        secondary: title,
      }
    : {
        icon: "page" as const,
        verb: msg(active ? "step_read" : "step_read_done"),
        main: title,
        secondary: part,
      };
}

const Summary: Component<CallProps> = (props) => {
  const row = createMemo(() => describe(props.call, props.running && pending(props.call), props));
  const status = () => {
    const call = props.call;
    if (failed(props)) return msg("step_failed");
    if (call.state === "output-denied" || call.approval?.approved === false)
      return msg("step_skipped");
    if (call.state === "approval-requested") return msg("step_waiting");
    if (!props.live && pending(call)) return msg("step_stopped");
    return "";
  };
  return (
    <>
      <Icon name={props.call.state === "approval-requested" ? "lock" : row().icon} size={15} />
      <span class={["shrink-0", { shimmer: props.active }]}>{row().verb}</span>
      <span class="truncate text-ink" title={row().main}>
        {row().main}
      </span>
      <Show when={row().secondary}>
        <span class="truncate" title={row().secondary}>
          {row().secondary}
        </span>
      </Show>
      <Show when={status()}>
        <span class="shrink-0">{status()}</span>
      </Show>
    </>
  );
};

function failed(context: CallProps) {
  return (
    context.call.state === "output-error" ||
    (context.call.state === "output-available" &&
      context.chat.toolFailed(context.message.id, context.call.toolCallId))
  );
}

const statusKeys: Record<ActStep["status"], MessageKey> = {
  done: "act_done",
  failed: "act_failed",
  unknown: "act_unknown",
  denied: "act_denied",
  user: "act_user",
};
const ActSteps: Component<{ steps: ActStep[] }> = (props) => (
  <ol data-act-steps class="mb-1.5 grid gap-0.5">
    <For each={props.steps} keyed={false}>
      {(step) => (
        <li class="flex gap-1.5">
          <span class="min-w-0 text-ink wrap-anywhere">
            {actionText(step())}
            {step().do === "fill" && step().value ? `: ${step().value}` : ""}
          </span>
          <span class="shrink-0">
            {msg(step().submitted ? "act_sent" : statusKeys[step().status])}
          </span>
        </li>
      )}
    </For>
  </ol>
);

const ToolRow: Component<CallProps> = (props) => {
  const [open, setOpen] = createSignal(false);
  const output = createMemo(() => {
    if (!open()) return "";
    const call = props.call;
    if (call.state === "output-error")
      return call.errorText && call.errorText !== "An error occurred."
        ? call.errorText
        : msg("step_failed");
    return detail(
      props.chat.toolOutput(props.message.id, call.toolCallId),
      call.type === "tool-list_tabs",
    );
  });
  return (
    <div class="min-w-0">
      <button
        type="button"
        data-step
        class="work-row group"
        aria-expanded={open() ? "true" : "false"}
        onClick={() => setOpen(!open())}
      >
        <Summary {...props} />
        <Arrow />
      </button>
      <Show when={open()}>
        <div class="my-1 rounded-lg border border-divider bg-input px-2.5 py-2 text-[0.78125rem] text-muted">
          <div class="flex items-center justify-between">
            {msg(failed(props) ? "step_error" : "step_result")}
            <Copy text={output()} />
          </div>
          <div data-step-detail class="max-h-60 overflow-auto whitespace-pre-wrap">
            <Show when={recordOf(props.message, props.call)?.steps}>
              {(steps) => <ActSteps steps={steps()} />}
            </Show>
            <Show when={props.call.state !== "approval-requested"}>
              <ToolText text={output()} />
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
};

type GroupProps = Context & { steps: Step[] };

const Current: Component<GroupProps> = (props) => {
  let line!: HTMLSpanElement;
  const shown = createRolling(
    () => {
      const step = activeStep(props.steps, props.running);
      return {
        key: step?.index ?? -1,
        part: step?.part,
        preview: step?.part.type === "reasoning" ? step.part.text : "",
        label: statistics(props.steps, props.running),
      };
    },
    () => line,
  );
  const tool = () => {
    const part = shown().part;
    return part?.type === "reasoning" ? undefined : part;
  };
  return (
    <span class="min-w-0 overflow-hidden">
      <span ref={line} class="flex items-center gap-1.5">
        <Show
          when={tool()}
          fallback={
            <>
              <Icon name="tabs" size={15} />
              <span class="shimmer shrink-0">
                {shown().part ? msg("work_thinking") : shown().label}
              </span>
              <Show when={shown().preview}>{(text) => <Preview text={text()} />}</Show>
            </>
          }
        >
          {(call) => <Summary {...props} call={call()} active />}
        </Show>
      </span>
    </span>
  );
};

export const Steps: Component<GroupProps> = (props) => {
  const [expanded, setExpanded] = createSignal(false);
  const grouped = () => props.steps.length > 1;
  const active = () => activeStep(props.steps, props.running)?.index;
  const rows = () => (
    <For each={props.steps} keyed={(step) => step.index}>
      {(step) => {
        const call = () => {
          const part = step().part;
          return part.type === "reasoning" ? undefined : part;
        };
        const text = () => {
          const part = step().part;
          return part.type === "reasoning" ? part.text : "";
        };
        const ms = () => {
          const meta = props.message.metadata;
          const index = step().thought;
          return "work" in meta && index !== undefined ? meta.work?.thoughts[index] : undefined;
        };
        return (
          <Show
            when={call()}
            fallback={
              <Reasoning
                grouped={grouped()}
                active={step().index === active()}
                text={text()}
                ms={ms()}
              />
            }
          >
            {(tool) => <ToolRow {...props} active={step().index === active()} call={tool()} />}
          </Show>
        );
      }}
    </For>
  );
  return (
    <Show when={grouped()} fallback={rows()}>
      <div class="min-w-0">
        <button
          type="button"
          data-steps="group"
          class="work-row group"
          aria-expanded={expanded() ? "true" : "false"}
          onClick={() => setExpanded(!expanded())}
        >
          <Show
            when={props.running && !expanded()}
            fallback={
              <>
                <Icon name="tabs" size={15} />
                {statistics(props.steps, props.running)}
              </>
            }
          >
            <Current {...props} />
          </Show>
          <Arrow />
        </button>
        <Show when={expanded()}>
          <Following steps>{rows()}</Following>
        </Show>
      </div>
    </Show>
  );
};
