import {
  type Component,
  createEffect,
  createSignal,
  For,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import type { Chat } from "../../chat/chat";
import { detailed, type Field, standard } from "../../recording/timeline";
import { msg } from "../i18n";
import type { Panel } from "./client";

const Results = lazy(() => import("./Results"));
const presets = ["standard", "detailed", "custom"] as const;
type Preset = (typeof presets)[number];

const RecordingPanel: Component<{
  state: Panel;
  chat: Chat;
  onStart: (fields: Field[], reload: boolean, recipient?: string) => void;
  onClose: () => void;
}> = (props) => {
  const ready = () => props.state.type === "ready" && props.state;
  const intent = () => (props.state.type === "ready" ? props.state.intent : undefined);
  const approval = () => {
    const value = intent();
    return value && "approvalId" in value ? value : undefined;
  };
  const previous = () => approval()?.previous;
  const [agent, setAgent] = createSignal(() => !!approval());
  const destination = () => (agent() ? props.chat.recordingRecipient() : null);
  const [reload, setReload] = createSignal(
    () =>
      props.state.type === "ready" &&
      props.state.reloadAllowed &&
      !previous() &&
      (!intent() || !!approval()),
  );
  const [preset, setPreset] = createSignal<Preset>(() => (previous() ? "custom" : "standard"));
  const [fields, setFields] = createSignal<readonly Field[]>(() => previous() ?? standard);
  const [editing, setEditing] = createSignal<readonly Field[] | null>(null);
  const [consent, setConsent] = createSignal(false);
  let panel!: HTMLElement;
  const selected = () => fields().filter((field) => field !== "schema");
  const blocked = () =>
    (fields().includes("schema") && !consent()) ||
    (agent() && !destination()) ||
    selected().length <= (previous()?.length ?? -1);
  const startText = () => {
    if (previous()) return msg("record_add_fields");
    if (approval()) return msg(reload() ? "record_refresh_continue" : "record_continue");
    if (agent()) return msg(reload() ? "record_queue_reload" : "record_queue");
    return msg(reload() ? "record_reload_start" : "record_start");
  };
  const terminal = () => props.state.type === "error" || props.state.type === "result";

  const choose = (name: Preset, values: readonly Field[]) => {
    setPreset(name);
    setFields(detailed.filter((field) => previous()?.includes(field) || values.includes(field)));
    setConsent(false);
    setEditing(null);
  };
  const endEdit = () => {
    setEditing(null);
    onSettled(() => {
      panel.querySelector<HTMLElement>("[data-preset=custom]")?.focus();
    });
  };
  const toggle = (field: Field, checked: boolean) => {
    setEditing((values) =>
      detailed.filter((item) => (item === field ? checked : values?.includes(item))),
    );
  };
  createEffect(
    () => props.state.type,
    () => {
      panel.focus();
    },
  );

  return (
    <section
      ref={panel}
      data-record-panel
      role="dialog"
      aria-modal="true"
      aria-label={msg("record_open")}
      tabindex="-1"
      class="history-sheet absolute inset-0 z-50 flex flex-col bg-surface text-[0.8125rem] wrap-anywhere outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.stopPropagation();
        if (editing()) endEdit();
        else if (props.state.type !== "result") props.onClose();
      }}
    >
      <div class="flex items-center justify-between gap-2 border-b border-divider p-3">
        <h2 class="text-sm font-semibold">
          {msg(props.state.type === "result" ? "record_results" : "record_open")}
        </h2>
        <Show
          when={terminal()}
          fallback={
            <button
              type="button"
              data-record-cancel
              class="btn-ghost"
              onClick={() => props.onClose()}
            >
              {msg("cancel")}
            </button>
          }
        >
          <button type="button" data-record-close class="btn-ghost" onClick={() => props.onClose()}>
            {msg(
              props.state.type === "result" && !props.state.savedId
                ? "record_delete"
                : "settings_close",
            )}
          </button>
        </Show>
      </div>
      <div class="min-h-0 overflow-y-auto p-3">
        <Switch>
          <Match when={props.state.type === "grant" && props.state.origin}>
            {(origin) => (
              <div class="grid gap-3">
                <strong>{origin()}</strong>
                <p>{msg("record_scope")}</p>
                <p>{msg("record_first")}</p>
                <button
                  type="button"
                  data-record-start
                  class="btn-primary"
                  onClick={() => props.onStart([], false)}
                >
                  {msg("record_enable")}
                </button>
              </div>
            )}
          </Match>
          <Match when={ready()}>
            {(offer) => (
              <div class="grid gap-3">
                <div>
                  <strong>{offer().origin}</strong>
                  <p>{msg("record_scope")}</p>
                  <p class="text-muted">{msg("record_target")}</p>
                </div>
                <Show when={!intent() && props.chat.state.mode === "agent"}>
                  <div class="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-record-manual
                      class="btn-ghost aria-pressed:bg-raised"
                      aria-pressed={!agent() ? "true" : "false"}
                      onClick={() => setAgent(false)}
                    >
                      {msg("record_manual")}
                    </button>
                    <button
                      type="button"
                      data-record-agent
                      class="btn-ghost aria-pressed:bg-raised"
                      aria-pressed={agent() ? "true" : "false"}
                      onClick={() => setAgent(true)}
                    >
                      {msg("record_agent")}
                    </button>
                  </div>
                </Show>
                <Show when={previous()}>
                  <p class="text-warn">{msg("record_upgrade_hint")}</p>
                </Show>
                <div class="flex flex-wrap gap-1 rounded-lg bg-raised p-1">
                  <For each={presets}>
                    {(name) => (
                      <button
                        type="button"
                        data-preset={name}
                        class="btn-ghost flex-1 aria-pressed:bg-input aria-pressed:text-ink aria-pressed:shadow-sm"
                        aria-pressed={(editing() ? "custom" : preset()) === name ? "true" : "false"}
                        onClick={() => {
                          if (name === "custom") setEditing((draft) => draft ?? fields());
                          else choose(name, name === "standard" ? standard : detailed);
                        }}
                      >
                        {msg(`record_${name}`)}
                      </button>
                    )}
                  </For>
                </div>
                <Show
                  when={editing()}
                  fallback={
                    <>
                      <div>
                        <p>{msg("record_fixed")}</p>
                        <p class="text-muted">
                          {fields().length
                            ? fields()
                                .map((field) => msg(`record_${field}`))
                                .join(" · ")
                            : msg("record_basic_only")}
                        </p>
                      </div>
                      <Show when={fields().includes("schema")}>
                        <div class="grid gap-1 rounded-lg border border-warn p-2">
                          <p class="text-warn">{msg("record_no_schema")}</p>
                          <label class="flex items-start gap-2">
                            <input
                              type="checkbox"
                              data-schema-consent
                              class="mt-1"
                              checked={consent()}
                              onChange={(e) => setConsent(e.currentTarget.checked)}
                            />
                            {msg("record_consent")}
                          </label>
                        </div>
                      </Show>
                      <Show when={!previous()}>
                        <div>
                          <label class="flex items-center gap-2">
                            <input
                              type="checkbox"
                              data-reload
                              disabled={!offer().reloadAllowed}
                              checked={reload()}
                              onChange={(e) => setReload(e.currentTarget.checked)}
                            />
                            {msg("record_reload")}
                          </label>
                          <Show when={reload()}>
                            <p class="text-warn">{msg("record_unsaved")}</p>
                          </Show>
                          <Show when={!offer().reloadAllowed}>
                            <p class="text-muted">{msg("record_no_reload")}</p>
                          </Show>
                        </div>
                      </Show>
                      <Show
                        when={agent()}
                        fallback={
                          <p class="text-xs text-muted">
                            {msg("record_local")} {msg("record_lost")}
                          </p>
                        }
                      >
                        <Show
                          when={destination()}
                          fallback={<p class="text-warn">{msg("no_model")}</p>}
                        >
                          {(to) => (
                            <p data-record-recipient>{msg("record_agent_share", to().label)}</p>
                          )}
                        </Show>
                        <p class="text-xs text-muted">{msg("record_background")}</p>
                      </Show>
                      <button
                        type="button"
                        data-record-start
                        disabled={blocked()}
                        class="btn-primary"
                        onClick={() => {
                          if (!blocked())
                            props.onStart(selected(), reload(), destination()?.recipient);
                        }}
                      >
                        {startText()}
                      </button>
                    </>
                  }
                >
                  {(draft) => (
                    <div class="grid gap-2">
                      <div class="flex flex-wrap gap-1">
                        <button
                          type="button"
                          class="btn-ghost"
                          data-select-all
                          onClick={() => setEditing(detailed)}
                        >
                          {msg("record_all")}
                        </button>
                        <button
                          type="button"
                          class="btn-ghost"
                          data-clear-fields
                          onClick={() => setEditing(previous() ?? [])}
                        >
                          {msg("record_clear")}
                        </button>
                      </div>
                      <For each={detailed}>
                        {(field) => (
                          <label class="flex items-center gap-2">
                            <input
                              type="checkbox"
                              data-field={field}
                              disabled={previous()?.includes(field)}
                              checked={draft().includes(field)}
                              onChange={(e) => toggle(field, e.currentTarget.checked)}
                            />
                            {msg(`record_${field}`)}
                          </label>
                        )}
                      </For>
                      <div class="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          class="btn-ghost"
                          data-cancel-fields
                          onClick={endEdit}
                        >
                          {msg("cancel")}
                        </button>
                        <button
                          type="button"
                          class="btn-primary"
                          data-apply-fields
                          onClick={() => {
                            choose("custom", draft());
                            endEdit();
                          }}
                        >
                          {msg("record_apply")}
                        </button>
                      </div>
                    </div>
                  )}
                </Show>
              </div>
            )}
          </Match>
          <Match when={props.state.type === "error" && props.state.reason}>
            {(reason) => (
              <p role="alert" data-record-error={reason()} class="text-error">
                {msg(`record_error_${reason()}`)}
              </p>
            )}
          </Match>
          <Match when={props.state.type === "result" && props.state}>
            {(result) => (
              <Loading>
                <Show when={result().saveFailed}>
                  <p class="mb-2 text-warn" role="alert">
                    {msg("record_save_failed")}
                  </p>
                </Show>
                <Results result={result()} chat={props.chat} onShared={props.onClose} />
              </Loading>
            )}
          </Match>
          <Match
            when={
              props.state.type !== "ready" &&
              props.state.type !== "grant" &&
              props.state.type !== "result" &&
              props.state.type !== "error" &&
              props.state.type
            }
          >
            {(stage) => <p role="status">{msg(`record_${stage()}`)}</p>}
          </Match>
        </Switch>
      </div>
    </section>
  );
};
export default RecordingPanel;
