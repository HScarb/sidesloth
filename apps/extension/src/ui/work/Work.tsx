// Modified from ZCode v4/ConversationTurnGroup.tsx and components/ai-elements/chat-loading.tsx (Apache-2.0).
import type { ChatMessage, TurnState } from "@sidesloth/core";
import { type Component, createMemo, createSignal, For, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import { ApprovalCard, type Request } from "./Approval";
import { Steps } from "./Steps";
import { actionText, confirmedActions, duration, title, type workOf } from "./work";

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
      const meta = props.message.metadata;
      if (record?.type === "data-approval" && "runId" in meta)
        result.push({
          id: call.approval.id,
          page: record.data,
          answerId: props.message.id,
          runId: meta.runId,
        });
    }
    return result;
  });
  /** Whether anything was sent is told from the record: models say "saved" when nothing was. */
  const confirmed = createMemo(() =>
    props.work.live ? null : confirmedActions(props.message.parts),
  );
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
      <Show when={confirmed()}>
        {(actions) => (
          <p data-confirmed={String(actions().length)} class="text-[0.78125rem] text-muted">
            {actions().length
              ? msg("act_confirmed", actions().map(actionText).join(" · "))
              : msg("act_none")}
          </p>
        )}
      </Show>
      <For each={requests()} keyed={(request) => request.id}>
        {(request) => (
          <ApprovalCard
            request={request()}
            chat={props.chat}
            onDecide={(...choice) => props.chat.decide(props.message.id, ...choice)}
          />
        )}
      </For>
    </>
  );
};
