import type { ChatDataParts, ChatMessage, ChatPart, TurnState } from "@sidesloth/core";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import type { Chat } from "../chat/chat";
import { Icon } from "./Icon";
import { msg } from "./i18n";

type Tool = Extract<ChatPart, { type: `tool-${string}` }>;
type Approval = ChatDataParts["approval"];
type Request = { id: string; page: Approval };
const isTool = (part: ChatPart): part is Tool =>
  part.type === "tool-list_tabs" || part.type === "tool-read_tab";
const pending = (call: Tool) =>
  call.state === "input-streaming" ||
  call.state === "input-available" ||
  (call.state === "approval-responded" && call.approval.approved);
function site(page: Approval) {
  try {
    return new URL(page.url).host;
  } catch {
    return page.url;
  }
}

const ApprovalCard: Component<{
  request: Request;
  onDecide: (id: string, allow: boolean) => Promise<void>;
}> = (props) => {
  const page = () => props.request.page;
  const title = () => page().title || site(page());
  const grant = () => page().reason === "grant";
  const [busy, setBusy] = createSignal(false);
  let active = true;
  onSettled(() => () => {
    active = false;
  });
  const choose = async (allow: boolean) => {
    setBusy(true);
    // No await before decide: requesting a host permission requires this click.
    try {
      await props.onDecide(props.request.id, allow);
    } finally {
      if (active) setBusy(false);
    }
  };
  return (
    <fieldset
      aria-label={msg("history_waiting")}
      class="grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 rounded-xl border border-action-border bg-input p-3"
    >
      <span class="mt-1 text-link">
        <Icon name={grant() ? "lock" : "tabs"} />
      </span>
      <div>
        <p class="font-medium">
          {grant() ? msg("allow_title", title(), site(page())) : msg("load_title", title())}
        </p>
        <Show when={grant()}>
          <p class="mt-0.5 text-[12.5px] text-muted">{msg("allow_hint")}</p>
        </Show>
        <div class="mt-2.5 flex flex-wrap gap-2 text-[13px]">
          <button
            type="button"
            data-allow={page().reason}
            class="btn-primary py-1.5"
            disabled={busy()}
            onClick={() => choose(true)}
          >
            {grant() ? msg("allow_site", site(page())) : msg("load_tab")}
          </button>
          <button
            type="button"
            data-skip={page().reason}
            class="btn-ghost"
            disabled={busy()}
            onClick={() => choose(false)}
          >
            {msg("skip_tab")}
          </button>
        </div>
      </div>
    </fieldset>
  );
};

// A list result is one JSON record per line inside a page fence. Display only
// titles and URLs, preserving any other text (including truncation notices).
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
        /* Non-record lines are plain text. */
      }
      return line;
    })
    .join("\n\n");
}

// A single 16k CJK text node can block layout on the first expansion. Keep
// completed slices in place, preferring paragraph and sentence boundaries.
const ToolText: Component<{ text: string }> = (props) => {
  const slices = createMemo(() => props.text.match(/.{640,960}[\n。！？ ]|.{1,960}/gsu) ?? []);
  const [shown, setShown] = createSignal(1);
  createEffect(
    () => slices().length - shown(),
    (remaining) => {
      if (remaining <= 0) return;
      const frame = requestAnimationFrame(() => setShown((n) => n + 1));
      return () => cancelAnimationFrame(frame);
    },
  );
  return (
    <For each={slices().slice(0, shown())} keyed={false}>
      {(slice) => (
        <div class="[content-visibility:auto] [contain-intrinsic-size:auto_24rem]">{slice()}</div>
      )}
    </For>
  );
};

export const AgentSteps: Component<{
  message: ChatMessage;
  status: TurnState["status"];
  last: boolean;
  chat: Chat;
}> = (props) => {
  const [expanded, setExpanded] = createSignal(false);
  const parts = () => props.message.parts;
  const calls = createMemo(() => parts().filter(isTool));
  const pages = createMemo(() => {
    const result = new Map<number, string>();
    for (const part of parts()) {
      if (part.type === "data-sources")
        for (const source of part.data) result.set(source.tabId, source.title || source.url);
    }
    return result;
  });
  const requests = createMemo(() => {
    const result: Request[] = [];
    if (props.status !== "waiting" || !props.last) return result;
    for (const call of calls()) {
      if (call.state !== "approval-requested") continue;
      const record = parts().find(
        (p) => p.type === "data-approval" && p.data.toolCallId === call.toolCallId,
      );
      if (record?.type === "data-approval")
        result.push({ id: call.approval.id, page: record.data });
    }
    return result;
  });
  const running = () => props.status === "running";
  const current = createMemo(() => {
    if (props.status === "waiting")
      return calls().findIndex((call) => call.state === "approval-requested");
    return running() ? calls().findIndex(pending) : -1;
  });
  const describe = (call: Tool) => {
    if (call.state === "output-error") return msg("step_failed");
    if (!running() && props.status !== "waiting" && pending(call)) return msg("step_stopped");
    if (call.type === "tool-list_tabs") return msg(pending(call) ? "step_list" : "step_list_done");
    const request = requests().find((r) => r.page.toolCallId === call.toolCallId);
    if (request)
      return request.page.reason === "grant"
        ? msg("step_waiting", site(request.page))
        : msg("step_loading", request.page.title || site(request.page));
    const input = call.input;
    if (
      !input ||
      typeof input !== "object" ||
      !("tabId" in input) ||
      typeof input.tabId !== "number"
    )
      return msg("reading");
    const title =
      pages().get(input.tabId) ||
      props.chat.tabTitle(props.message.id, input.tabId) ||
      msg("step_tab", String(input.tabId));
    if (call.approval?.approved === false) return msg("step_skipped", title);
    if ("query" in input && typeof input.query === "string")
      return msg(pending(call) ? "step_search" : "step_search_done", title, input.query);
    const part =
      "part" in input && typeof input.part === "number" ? msg("step_part", String(input.part)) : "";
    return `${msg(pending(call) ? "step_read" : "step_read_done", title)} ${part}`.trim();
  };
  const summary = () => {
    const call = calls()[current()];
    if (call) return describe(call);
    if (running()) return msg("answer_running");
    return msg("steps_summary", String(calls().length), String(pages().size));
  };
  return (
    <>
      <Show
        when={calls().length > 0}
        fallback={
          <Show when={running()}>
            <div class="flex items-center gap-2 text-[13px] text-muted">
              <span class="run-dot" />
              {msg("agent_start")}
            </div>
          </Show>
        }
      >
        <div class="text-[13px]">
          <button
            type="button"
            data-steps
            class="group flex w-full items-center gap-2 py-0.5 text-start text-muted hover:text-ink"
            aria-expanded={expanded() ? "true" : "false"}
            onClick={() => setExpanded(!expanded())}
          >
            <Show
              when={running()}
              fallback={<Icon name={requests().length ? "lock" : "list"} size={14} />}
            >
              <span class="run-dot" />
            </Show>
            <span class="truncate">{summary()}</span>
            <Show when={current() >= 0}>
              <span class="shrink-0 text-xs">{msg("step_number", String(current() + 1))}</span>
            </Show>
            <span class="ml-auto group-aria-expanded:rotate-180">
              <Icon name="down" size={14} />
            </span>
          </button>
          <Show when={expanded()}>
            <ol class="mt-0.5 ml-1 grid border-l border-divider">
              <For each={calls()} keyed={(call) => call.toolCallId}>
                {(call, index) => {
                  const [open, setOpen] = createSignal(false);
                  const available = () => call().state === "output-available";
                  const list = () => call().type === "tool-list_tabs";
                  const output = () =>
                    detail(props.chat.toolOutput(props.message.id, call().toolCallId), list());
                  return (
                    <li class="relative -ml-[4.5px] pb-1 pl-5 [contain-intrinsic-size:auto_24px] [content-visibility:auto]">
                      <span
                        aria-hidden="true"
                        class={[
                          "absolute top-2 left-0 size-2 rounded-full border border-input-border",
                          available() ? "bg-input-border" : "bg-surface",
                          {
                            "run-dot": running() && index() === current(),
                            "border-dashed": call().approval?.approved === false,
                          },
                        ]}
                      />
                      <button
                        type="button"
                        data-step
                        class="flex w-full items-start gap-1.5 rounded-md py-0.5 text-start enabled:hover:bg-citation/55"
                        disabled={!available()}
                        aria-expanded={available() && open() ? "true" : "false"}
                        onClick={() => setOpen(!open())}
                      >
                        <span class="mt-1 text-muted">
                          <Icon
                            name={
                              list()
                                ? "tabs"
                                : call().state === "approval-requested"
                                  ? "lock"
                                  : "page"
                            }
                            size={14}
                          />
                        </span>
                        {describe(call())}
                      </button>
                      <Show when={available() && open()}>
                        <div
                          data-step-detail
                          class="my-1 max-h-60 overflow-auto rounded-lg border border-divider bg-input px-2.5 py-2 text-[12.5px] whitespace-pre-wrap text-muted"
                        >
                          <ToolText text={output()} />
                        </div>
                      </Show>
                    </li>
                  );
                }}
              </For>
            </ol>
          </Show>
        </div>
      </Show>
      <For each={requests()} keyed={(request) => request.id}>
        {(request) => (
          <ApprovalCard
            request={request()}
            onDecide={(id, allow) => props.chat.decide(props.message.id, id, allow)}
          />
        )}
      </For>
    </>
  );
};
