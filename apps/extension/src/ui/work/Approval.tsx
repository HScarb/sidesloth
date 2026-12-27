// What the reader is asked before the Agent goes on. Everything shown is read
// from the page or the address by code; nothing the model wrote is repeated.
import { parseUrl } from "@sidesloth/actions/url";
import type { ChatDataParts, PageAction } from "@sidesloth/core";
import {
  type Component,
  createSignal,
  For,
  onSettled,
  type ParentComponent,
  Show,
  useContext,
} from "solid-js";
import type { Chat } from "../../chat/chat";
import { Icon } from "../Icon";
import { type MessageKey, msg } from "../i18n";
import { RecordingActions } from "../recording/client";

type Approval = ChatDataParts["approval"];
export type Request = { id: string; page: Approval; answerId: string; runId: string };
type Reason<T extends Approval["reason"]> = Extract<Approval, { reason: T }>;
type Decide = (id: string, allow: boolean, self?: boolean) => Promise<void>;

const hostOf = (url: string) => parseUrl(url)?.host || url;

const Card: ParentComponent<{ icon: "lock" | "tabs" | "agent" }> = (props) => (
  <fieldset
    aria-label={msg("history_waiting")}
    class="grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 rounded-xl border border-action-border bg-input p-3"
  >
    <span class="mt-0.5 text-link">
      <Icon name={props.icon} />
    </span>
    <div class="min-w-0">{props.children}</div>
  </fieldset>
);

const Hint: ParentComponent = (props) => (
  <p class="mt-0.5 text-[0.78125rem] text-muted">{props.children}</p>
);

type Action = { id: string; label: string; primary?: boolean; run: () => Promise<void> | void };
/** One decision at a time: a second click before the first has gone out does nothing. */
const Actions: Component<{ reason: string; actions: Action[] }> = (props) => {
  const [busy, setBusy] = createSignal(false);
  let active = true;
  onSettled(() => () => {
    active = false;
  });
  const choose = async (action: Action) => {
    setBusy(true);
    try {
      await action.run();
    } finally {
      if (active) setBusy(false);
    }
  };
  return (
    <div class="mt-2.5 flex flex-wrap gap-2 text-[0.8125rem]">
      <For each={props.actions}>
        {(action) => (
          <button
            type="button"
            {...{ [`data-${action.id}`]: props.reason }}
            class={action.primary ? "btn-primary py-1.5" : "btn-ghost"}
            disabled={busy()}
            onClick={() => choose(action)}
          >
            {action.label}
          </button>
        )}
      </For>
    </div>
  );
};

const Access: Component<{ request: Request; onDecide: Decide }> = (props) => {
  const page = () => props.request.page;
  const title = () => page().title || hostOf(page().url);
  const grant = () => page().reason === "grant";
  return (
    <Card icon={grant() ? "lock" : "tabs"}>
      <p class="font-medium">
        {grant() ? msg("allow_title", title(), hostOf(page().url)) : msg("load_title", title())}
      </p>
      <Show when={grant()}>
        <Hint>{msg("allow_hint")}</Hint>
      </Show>
      <Actions
        reason={page().reason}
        actions={[
          {
            id: "allow",
            label: grant() ? msg("allow_site", hostOf(page().url)) : msg("load_tab"),
            primary: true,
            run: () => props.onDecide(props.request.id, true),
          },
          {
            id: "skip",
            label: msg("skip_tab"),
            run: () => props.onDecide(props.request.id, false),
          },
        ]}
      />
    </Card>
  );
};

const kinds: Record<NonNullable<PageAction["kind"]>, MessageKey> = {
  submit: "confirm_submit",
  delete: "confirm_delete",
  write: "confirm_write",
  enter: "confirm_enter",
  click: "confirm_click",
};
const mine: Record<NonNullable<PageAction["mine"]>, MessageKey> = {
  secret: "mine_secret",
  pay: "mine_pay",
  grant: "mine_grant",
  upload: "mine_upload",
  bank: "mine_bank",
};

const Fact: Component<{ label: string; value: string }> = (props) => (
  <Show when={props.value}>
    <dt class="text-muted">{props.label}</dt>
    <dd class="min-w-0 wrap-anywhere whitespace-pre-wrap">{props.value}</dd>
  </Show>
);

const Write: Component<{
  id: string;
  page: Reason<"write">;
  chat: Chat;
  onDecide: Decide;
}> = (props) => {
  const action = () => props.page.action;
  /** The reader does it: from the start when nobody else may, or because they said so. */
  const [self, setSelf] = createSignal(() => action().mine !== null);
  const elsewhere = () => props.chat.state.target?.tabId !== props.page.tabId;
  const address = () => {
    const { to } = action();
    const url = parseUrl(to);
    return url ? `${url.host}${url.pathname}` : to;
  };
  const title = () => {
    const { mine: why, kind } = action();
    if (why) return msg(mine[why]);
    return msg(kinds[kind ?? "click"], hostOf(props.page.url));
  };
  const show = async () => {
    if (elsewhere()) await props.chat.activateRef(props.page.tabId);
  };
  const deny: Action = {
    id: "skip",
    label: msg("confirm_deny"),
    run: () => props.onDecide(props.id, false),
  };
  const actions = (): Action[] =>
    self()
      ? [
          {
            id: "continue",
            label: msg("confirm_continue"),
            primary: true,
            run: () => props.onDecide(props.id, false, true),
          },
          deny,
        ]
      : [
          {
            id: "allow",
            label: msg("confirm_allow"),
            primary: true,
            run: () => props.onDecide(props.id, true),
          },
          {
            id: "self",
            label: msg("confirm_self"),
            run: async () => {
              setSelf(true);
              await show();
            },
          },
          deny,
        ];
  return (
    <Card icon="agent">
      <p class="font-medium wrap-anywhere">{title()}</p>
      <dl class="mt-1.5 grid max-h-60 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 overflow-auto text-[0.78125rem]">
        <Fact label={msg("confirm_control")} value={action().name || msg("confirm_unnamed")} />
        <Fact label={msg("confirm_to")} value={address()} />
        <Fact label={msg("confirm_row")} value={action().row} />
        <Fact label={msg("act_fill")} value={action().text} />
        <For each={action().fields}>
          {([name, value]) => <Fact label={name || "—"} value={value || msg("confirm_empty")} />}
        </For>
      </dl>
      <Show when={self()}>
        <Hint>{msg("confirm_self_hint")}</Hint>
      </Show>
      <Show when={elsewhere()}>
        <button
          type="button"
          data-show-page
          class="mt-1.5 text-[0.78125rem] text-link underline underline-offset-2"
          onClick={() => void show()}
        >
          {msg("confirm_switch")}
        </button>
      </Show>
      <Actions reason="write" actions={actions()} />
    </Card>
  );
};

const Sites: Component<{ id: string; page: Reason<"site">; onDecide: Decide }> = (props) => (
  <Card icon="lock">
    <p class="font-medium">{msg("site_title", hostOf(props.page.url))}</p>
    <Hint>{msg("site_hint")}</Hint>
    <ul class="mt-1 text-[0.78125rem] wrap-anywhere">
      <For each={props.page.sites}>{(origin) => <li data-site>{hostOf(origin)}</li>}</For>
    </ul>
    <Actions
      reason="site"
      actions={[
        {
          id: "allow",
          label: msg("confirm_allow"),
          primary: true,
          run: () => props.onDecide(props.id, true),
        },
        { id: "skip", label: msg("confirm_deny"), run: () => props.onDecide(props.id, false) },
      ]}
    />
  </Card>
);

const Address: Component<{ id: string; page: Reason<"url">; onDecide: Decide }> = (props) => (
  <Card icon="tabs">
    <p class="font-medium">{msg("url_title")}</p>
    <p data-address class="mt-1 max-h-40 overflow-auto text-[0.78125rem] break-all">
      {props.page.to}
    </p>
    <Hint>{msg("url_hint")}</Hint>
    <Actions
      reason="url"
      actions={[
        {
          id: "allow",
          label: msg("url_open"),
          primary: true,
          run: () => props.onDecide(props.id, true),
        },
        { id: "skip", label: msg("confirm_deny"), run: () => props.onDecide(props.id, false) },
      ]}
    />
  </Card>
);

const Recording: Component<{
  request: Request;
  page: Reason<"recording">;
  chat: Chat;
  onDecide: Decide;
}> = (props) => {
  const recording = useContext(RecordingActions);
  // The approval retains the original reference. Only the worker knows the paused document.
  const target = () => {
    const { tabId, upgrade, url } = props.page;
    const { answerId, runId } = props.request;
    const { recordings, conversationId } = props.chat.state;
    const origin = upgrade
      ? recordings?.find(
          (item) =>
            item.id === conversationId &&
            item.answerId === answerId &&
            item.runId === runId &&
            item.tabId === tabId &&
            item.paused &&
            !item.switching,
        )?.origin
      : parseUrl(url)?.origin;
    return origin ? { origin, tabId, answerId } : undefined;
  };
  return (
    <Card icon="agent">
      <Show when={target()} fallback={<Hint>{msg("record_switching")}</Hint>}>
        {(current) => (
          <>
            <p class="font-medium wrap-anywhere">
              {msg(props.page.upgrade ? "record_ask_upgrade" : "record_ask", current().origin)}
            </p>
            <Hint>{msg("record_request_hint")}</Hint>
            <Actions
              reason="recording"
              actions={[
                {
                  id: "allow",
                  label: msg("record_review_settings"),
                  primary: true,
                  run: () =>
                    recording.review({
                      ...current(),
                      approvalId: props.request.id,
                      upgrade: props.page.upgrade,
                    }),
                },
                {
                  id: "self",
                  label: msg("record_manual"),
                  run: () => {
                    const id = props.chat.state.conversationId;
                    if (id)
                      return recording.takeOver({ ...current(), id, runId: props.request.runId });
                  },
                },
                {
                  id: "skip",
                  label: msg("confirm_deny"),
                  run: () => props.onDecide(props.request.id, false),
                },
              ]}
            />
          </>
        )}
      </Show>
    </Card>
  );
};

export const ApprovalCard: Component<{ request: Request; chat: Chat; onDecide: Decide }> = (
  props,
) => {
  const as = <T extends Approval["reason"]>(reason: T) => {
    const { page } = props.request;
    return page.reason === reason ? (page as Reason<T>) : undefined;
  };
  return (
    <>
      <Show when={as("grant") ?? as("load")}>
        <Access request={props.request} onDecide={props.onDecide} />
      </Show>
      <Show when={as("recording")}>
        {(page) => (
          <Recording
            request={props.request}
            page={page()}
            chat={props.chat}
            onDecide={props.onDecide}
          />
        )}
      </Show>
      <Show when={as("write")}>
        {(page) => (
          <Write id={props.request.id} page={page()} chat={props.chat} onDecide={props.onDecide} />
        )}
      </Show>
      <Show when={as("site")}>
        {(page) => <Sites id={props.request.id} page={page()} onDecide={props.onDecide} />}
      </Show>
      <Show when={as("url")}>
        {(page) => <Address id={props.request.id} page={page()} onDecide={props.onDecide} />}
      </Show>
    </>
  );
};
