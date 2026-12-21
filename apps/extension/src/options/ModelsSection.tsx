import type { Model, Provider } from "@sidesloth/llm";
import {
  type Component,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  useContext,
} from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { flag } from "./format";
import { ModelRow } from "./ModelRow";
import type { Filter } from "./state";

/** Every row has this height, so a list of hundreds renders only the rows in view. */
export const ROW_HEIGHT = 56;
const VIEW_ROWS = 8;
const OVERSCAN = 4;

const ModelList: Component<{ provider: Provider; models: readonly Model[]; fresh: Set<string> }> = (
  props,
) => {
  const [top, setTop] = createSignal(0);
  let frame = 0;
  let pending = 0;
  onSettled(() => () => cancelAnimationFrame(frame));
  const onScroll = (event: Event) => {
    pending = (event.currentTarget as HTMLElement).scrollTop;
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        setTop(pending);
      });
  };
  const range = createMemo(() => {
    const count = props.models.length;
    const shown = VIEW_ROWS + OVERSCAN * 2;
    const first = Math.floor(top() / ROW_HEIGHT) - OVERSCAN;
    const start = Math.max(0, Math.min(first, count - shown));
    const end = Math.min(count, start + shown);
    return { start, end, count };
  });
  const rows = () => props.models.slice(range().start, range().end);
  return (
    <div
      class="mscroll"
      style={{ "max-height": `${ROW_HEIGHT * VIEW_ROWS}px` }}
      onScroll={onScroll}
      data-model-list
    >
      <div
        style={{
          "padding-top": `${range().start * ROW_HEIGHT}px`,
          "padding-bottom": `${(range().count - range().end) * ROW_HEIGHT}px`,
        }}
      >
        <For each={rows()}>
          {(model) => (
            <ModelRow provider={props.provider} model={model} fresh={props.fresh.has(model.id)} />
          )}
        </For>
      </div>
    </div>
  );
};

const AddModel: Component<{ provider: Provider; onClose: () => void }> = (props) => {
  const options = useContext(OptionsContext);
  const [id, setId] = createSignal("");
  const add = async () => {
    const model = id().trim();
    if (!model) return;
    const promise = options.addModel(props.provider.id, model);
    props.onClose();
    await promise;
  };
  return (
    <div class="addmodel">
      <input
        class="inp sm mono"
        value={id()}
        placeholder={msg("options_model_id_placeholder")}
        aria-label={msg("options_model_id")}
        onInput={(e) => setId(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void add();
        }}
      />
      <button type="button" class="btn btn-ghost btn-sm" onClick={() => props.onClose()}>
        {msg("options_cancel")}
      </button>
      <button
        type="button"
        class="btn btn-primary btn-sm"
        data-add-model
        disabled={!id().trim()}
        onClick={() => void add()}
      >
        {msg("options_add")}
      </button>
    </div>
  );
};

export const ModelsSection: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const [adding, setAdding] = createSignal(false);
  const pid = () => props.provider.id;
  const fresh = createMemo(() => new Set(options.state.fresh[pid()] ?? []));
  const all = () => props.provider.models;
  const enabled = () => all().filter((m) => m.enabled);
  const filtered = createMemo(() => {
    const filter = options.state.filter;
    const query = options.state.query.trim().toLowerCase();
    const set = fresh();
    return all().filter(
      (m) =>
        (filter === "on" ? m.enabled : filter === "new" ? set.has(m.id) : true) &&
        (!query ||
          m.id.toLowerCase().includes(query) ||
          m.prefs.displayName.toLowerCase().includes(query)),
    );
  });
  const fetching = () => !!options.state.fetching[pid()];
  const diff = () => options.state.diff[pid()];
  const listed = () => all().filter((m) => m.source === "list" && m.listed).length;
  const fetchedAt = () =>
    props.provider.fetchedAt === null
      ? msg("options_never_fetched")
      : new Date(props.provider.fetchedAt).toLocaleString();
  const setFilter = (filter: Filter) =>
    options.setState((s) => {
      s.filter = filter;
    });

  const fetchButton = (primary: boolean) => (
    <button
      type="button"
      class={["btn", primary ? "btn-primary" : "btn-secondary btn-sm", { busy: fetching() }]}
      data-fetch
      disabled={fetching()}
      onClick={() => void options.fetchModels(pid())}
    >
      <Icon name="refresh" size={14} />
      {msg(fetching() ? "options_fetching" : primary ? "options_fetch" : "options_refetch")}
    </button>
  );

  return (
    <div class="sec" data-sec="models">
      <div class="sec-head">
        <h3>{msg("options_models")}</h3>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          data-test-enabled
          disabled={!enabled().length}
          onClick={() =>
            void options.testModels(
              pid(),
              enabled().map((m) => m.id),
            )
          }
        >
          <Icon name="play" size={12} />
          {msg("options_test_enabled")}
        </button>
        <button type="button" class="btn btn-ghost btn-sm" onClick={() => setAdding(true)}>
          <Icon name="plus" size={14} />
          {msg("options_add_model")}
        </button>
        <Show when={all().length > 0}>{fetchButton(false)}</Show>
      </div>
      <Show when={all().length > 0}>
        <div class="mtools">
          <fieldset class="seg">
            <legend class="sr-only">{msg("options_filter")}</legend>
            <button
              type="button"
              aria-pressed={flag(options.state.filter === "on")}
              onClick={() => setFilter("on")}
            >
              {msg("options_filter_on")}
              <span class="n">{enabled().length}</span>
            </button>
            <button
              type="button"
              aria-pressed={flag(options.state.filter === "all")}
              onClick={() => setFilter("all")}
            >
              {msg("options_filter_all")}
              <span class="n">{all().length}</span>
            </button>
            <Show when={fresh().size > 0}>
              <button
                type="button"
                aria-pressed={flag(options.state.filter === "new")}
                onClick={() => setFilter("new")}
              >
                {msg("options_filter_new")}
                <span class="n">{fresh().size}</span>
              </button>
            </Show>
          </fieldset>
          <div class="search">
            <Icon name="search" size={14} />
            <input
              class="inp sm"
              type="search"
              value={options.state.query}
              placeholder={msg("options_search")}
              aria-label={msg("options_search")}
              onInput={(e) => {
                const query = e.currentTarget.value;
                options.setState((s) => {
                  s.query = query;
                });
              }}
            />
          </div>
        </div>
        <p class="mmeta">{msg("options_models_meta", fetchedAt(), String(listed()))}</p>
      </Show>
      <Show when={diff()}>
        {(d) => (
          <div class="diff" role="status" data-diff>
            <p>
              {d().added || d().dropped
                ? msg("options_diff", String(d().added), String(d().dropped))
                : msg("options_diff_none")}
            </p>
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              aria-label={msg("options_close")}
              onClick={() => {
                const id = pid();
                options.setState((s) => {
                  delete s.diff[id];
                });
              }}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
      </Show>
      <div class="models">
        <Show
          when={all().length > 0}
          fallback={
            <div class="empty">
              <p>{msg("options_no_models")}</p>
              {fetchButton(true)}
            </div>
          }
        >
          <Show
            when={filtered().length > 0}
            fallback={
              <div class="empty">
                <p>
                  {options.state.query.trim()
                    ? msg("options_no_match", options.state.query.trim())
                    : options.state.filter === "on"
                      ? msg("options_none_enabled")
                      : msg("options_none_new")}
                </p>
              </div>
            }
          >
            <ModelList provider={props.provider} models={filtered()} fresh={fresh()} />
          </Show>
        </Show>
        <Show when={adding()}>
          <AddModel provider={props.provider} onClose={() => setAdding(false)} />
        </Show>
      </div>
    </div>
  );
};
