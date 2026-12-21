import type { ApiKey, Provider } from "@sidesloth/llm";
import { type Component, createSignal, For, Match, Show, Switch, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { flag, formatMs } from "./format";
import { lastFour } from "./rules";

const KeyRow: Component<{ provider: Provider; apiKey: ApiKey }> = (props) => {
  const options = useContext(OptionsContext);
  const pid = () => props.provider.id;
  const result = () => options.state.status[pid()]?.keys[props.apiKey.id];
  const running = () => !!options.state.running[pid()]?.[`k:${props.apiKey.id}`];
  return (
    <div class={["key", { off: !props.apiKey.enabled }]} data-key={props.apiKey.id}>
      <span class="kname">{props.apiKey.label}</span>
      <span class="ktail mono">••••{lastFour(props.apiKey.key)}</span>
      <Switch
        fallback={
          <div class="kres">
            <span>{msg("options_untested")}</span>
          </div>
        }
      >
        <Match when={running()}>
          <div class="kres">
            <span class="dot run" />
            <span>{msg("options_testing")}</span>
          </div>
        </Match>
        <Match when={result()?.ok}>
          <div class="kres">
            <span class="dot ok" />
            <span>{msg("options_key_ok", formatMs(result()?.ms))}</span>
          </div>
        </Match>
        <Match when={result()}>
          <div class="kres bad">
            <span class="dot bad" />
            <span title={result()?.error}>{result()?.error}</span>
          </div>
        </Match>
      </Switch>
      <button
        type="button"
        class="switch"
        role="switch"
        aria-checked={flag(props.apiKey.enabled)}
        aria-label={msg("options_use_key", props.apiKey.label)}
        onClick={() => {
          const id = props.apiKey.id;
          options.edit(pid(), (p) => {
            const key = p.keys.find((k) => k.id === id);
            if (key) key.enabled = !key.enabled;
          });
        }}
      >
        <span class="track" />
      </button>
      <div class="macts">
        <button
          type="button"
          class="icon-btn icon-btn--sm"
          title={msg("options_test_key")}
          aria-label={msg("options_test_named", props.apiKey.label)}
          disabled={running()}
          onClick={() => void options.testKeys(pid(), [props.apiKey.id])}
        >
          <Icon name="play" size={13} />
        </button>
        <button
          type="button"
          class="icon-btn icon-btn--sm"
          title={msg("options_delete_key")}
          aria-label={msg("options_delete_named", props.apiKey.label)}
          onClick={() => {
            const id = props.apiKey.id;
            options.edit(pid(), (p) => {
              p.keys = p.keys.filter((k) => k.id !== id);
            });
          }}
        >
          <Icon name="trash" size={15} />
        </button>
      </div>
    </div>
  );
};

/** The key text lives only in the form until it is added; it is never put back. */
const KeyForm: Component<{ provider: Provider; onClose: () => void }> = (props) => {
  const options = useContext(OptionsContext);
  const [label, setLabel] = createSignal("");
  const [raw, setRaw] = createSignal("");
  const add = () => {
    const text = raw().trim();
    if (!text) return;
    void options.addKey(props.provider.id, label(), text);
    props.onClose();
  };
  return (
    <div class="keyform">
      <input
        class="inp sm"
        value={label()}
        placeholder={msg("options_key_label_placeholder")}
        aria-label={msg("options_key_label")}
        onInput={(e) => setLabel(e.currentTarget.value)}
      />
      <input
        class="inp sm mono"
        type="password"
        autocomplete="off"
        value={raw()}
        placeholder={msg("options_key_placeholder")}
        aria-label={msg("options_key")}
        onInput={(e) => setRaw(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
        }}
      />
      <button type="button" class="btn btn-ghost btn-sm" onClick={() => props.onClose()}>
        {msg("options_cancel")}
      </button>
      <button
        type="button"
        class="btn btn-primary btn-sm"
        data-add-key
        disabled={!raw().trim()}
        onClick={add}
      >
        {msg("options_test_and_add")}
      </button>
    </div>
  );
};

export const Keys: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const [adding, setAdding] = createSignal(false);
  const enabled = () => props.provider.keys.filter((k) => k.enabled);
  return (
    <div class="sec" data-sec="keys">
      <div class="sec-head">
        <h3>{msg("options_keys")}</h3>
        <Show when={enabled().length > 0}>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            onClick={() =>
              void options.testKeys(
                props.provider.id,
                enabled().map((k) => k.id),
              )
            }
          >
            <Icon name="play" size={12} />
            {msg("options_test_all")}
          </button>
        </Show>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          disabled={adding()}
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" size={14} />
          {msg("options_add_key")}
        </button>
      </div>
      <div class="keys">
        <For each={props.provider.keys}>
          {(key) => <KeyRow provider={props.provider} apiKey={key} />}
        </For>
        <Show when={adding()}>
          <KeyForm provider={props.provider} onClose={() => setAdding(false)} />
        </Show>
        <Show when={!props.provider.keys.length && !adding()}>
          <div class="nokey">{msg("options_no_keys")}</div>
        </Show>
      </div>
      <p class="hint">
        <Show when={enabled().length > 1}>{msg("options_keys_order")} </Show>
        {msg("options_keys_hint")}
      </p>
    </div>
  );
};
