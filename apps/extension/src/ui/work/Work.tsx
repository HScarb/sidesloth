// Modified from ZCode v4/ConversationTurnGroup.tsx and components/ai-elements/chat-loading.tsx (Apache-2.0).
import type { ChatDataParts, ChatMessage, TurnState } from "@sidesloth/core";
import { type Component, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import { Steps } from "./Steps";
import { duration, title, type workOf } from "./work";

type Approval = ChatDataParts["approval"];
type Request = { id: string; page: Approval };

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
      <span class="mt-0.5 text-link">
        <Icon name={grant() ? "lock" : "tabs"} />
      </span>
      <div>
        <p class="font-medium">
          {grant() ? msg("allow_title", title(), site(page())) : msg("load_title", title())}
        </p>
        <Show when={grant()}>
          <p class="mt-0.5 text-[0.78125rem] text-muted">{msg("allow_hint")}</p>
        </Show>
        <div class="mt-2.5 flex flex-wrap gap-2 text-[0.8125rem]">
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

export const Work: Component<{
  message: ChatMessage;
  chat: Chat;
  status: TurnState["status"];
  last: boolean;
  now: number;
  work: ReturnType<typeof workOf>;
  body: Component<{ text: string }>;
}> = (props) => {
  const [expanded, setExpanded] = createSignal(() => props.work.expanded);
  const running = () => props.last && props.status === "running";
  const timing = () => {
    const meta = props.message.metadata;
    return "turn" in meta ? meta : undefined;
  };
  const elapsed = () =>
    (timing()?.work?.activeMs ?? 0) + Math.max(0, props.now - (timing()?.updatedAt ?? props.now));
  const requests = createMemo(() => {
    const result: Request[] = [];
    if (props.status !== "waiting" || !props.last) return result;
    for (const call of props.message.parts) {
      if (!("toolCallId" in call) || call.state !== "approval-requested") continue;
      const record = props.message.parts.find(
        (part) => part.type === "data-approval" && part.data.toolCallId === call.toolCallId,
      );
      if (record?.type === "data-approval")
        result.push({ id: call.approval.id, page: record.data });
    }
    return result;
  });
  return (
    <>
      <Show when={!props.work.live && props.work.hasWork}>
        <button
          type="button"
          data-steps="work"
          class="work-row group border-b border-divider"
          aria-expanded={expanded() ? "true" : "false"}
          onClick={() => setExpanded(!expanded())}
        >
          {title(props.status, timing()?.work?.activeMs)}
          <span class="group-aria-expanded:rotate-90">
            <Icon name="right" size={14} />
          </span>
        </button>
      </Show>
      <For each={props.work.rows} keyed={(row) => row.index}>
        {(row, index) => {
          const steps = () => {
            const item = row();
            return "steps" in item ? item.steps : undefined;
          };
          const text = () => {
            const item = row();
            return "text" in item ? item.text : "";
          };
          return (
            <Show when={props.work.live || row().index === props.work.final?.index || expanded()}>
              <div data-part={row().index} class="min-w-0">
                <Show
                  when={steps()}
                  fallback={
                    <Show when={"trimmed" in row()} fallback={<props.body text={text()} />}>
                      <div class="flex items-center gap-2 text-center text-xs text-muted before:flex-1 before:border-t before:border-divider after:flex-1 after:border-t after:border-divider">
                        {msg("work_trimmed")}
                      </div>
                    </Show>
                  }
                >
                  {(group) => (
                    <Steps
                      steps={group()}
                      message={props.message}
                      chat={props.chat}
                      live={props.work.live}
                      running={running() && index() === props.work.rows.length - 1}
                    />
                  )}
                </Show>
              </div>
            </Show>
          );
        }}
      </For>
      <Show when={running()}>
        <div
          data-working
          role="status"
          class="flex items-center gap-2 text-[0.8125rem] text-muted tabular-nums"
        >
          <span class="run-dot" />
          <span class="shimmer">{msg("work_running")}</span> · {duration(elapsed(), true)}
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
