import type { Provider } from "@sidesloth/llm";
import { type Component, createMemo, createSignal, Show, useContext } from "solid-js";
import { withProviderFacts } from "../platform/model-facts";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { Advanced } from "./Advanced";
import { Connection } from "./Connection";
import { OptionsContext } from "./controller";
import { flag } from "./format";
import { Keys } from "./Keys";
import { ModelsSection } from "./ModelsSection";

const DeleteConfirm: Component<{ provider: Provider; onCancel: () => void }> = (props) => {
  const options = useContext(OptionsContext);
  const used = () => options.state.choice.selected?.provider === props.provider.id;
  const name = () => props.provider.name.trim() || msg("options_unnamed_provider");
  return (
    <div class="confirm" role="alertdialog" aria-label={msg("options_confirm")}>
      <p>
        {msg(
          "options_delete_confirm",
          name(),
          String(props.provider.keys.length),
          String(props.provider.models.length),
        )}
        <Show when={used()}> {msg("options_delete_used")}</Show>
      </p>
      <button type="button" class="btn btn-ghost btn-sm" onClick={() => props.onCancel()}>
        {msg("options_cancel")}
      </button>
      <button
        type="button"
        class="btn btn-danger btn-sm"
        data-delete-provider
        onClick={() => options.deleteProvider(props.provider.id)}
      >
        {msg("options_delete")}
      </button>
    </div>
  );
};

const Detail: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const [confirming, setConfirming] = createSignal(false);
  const catalog = createMemo(() => withProviderFacts(props.provider));
  const isNew = () => !options.state.saved.providers.some((p) => p.id === props.provider.id);
  return (
    <section class="detail" aria-label={props.provider.name || msg("options_unnamed_provider")}>
      <div class="dhead">
        <button
          type="button"
          class="icon-btn back"
          aria-label={msg("options_back")}
          onClick={() =>
            options.setState((s) => {
              s.view = "list";
            })
          }
        >
          <Icon name="back" size={18} />
        </button>
        <input
          class="pname"
          value={props.provider.name}
          placeholder={msg("options_name_placeholder")}
          aria-label={msg("options_name")}
          onInput={(e) => {
            const name = e.currentTarget.value;
            options.edit(props.provider.id, (p) => {
              p.name = name;
            });
          }}
        />
        <Show when={!isNew()}>
          <button
            type="button"
            class="switch"
            role="switch"
            aria-checked={flag(props.provider.enabled)}
            onClick={() =>
              options.edit(props.provider.id, (p) => {
                p.enabled = !p.enabled;
              })
            }
          >
            <span class="track" />
            <span>{msg(props.provider.enabled ? "options_enabled" : "options_disabled")}</span>
          </button>
        </Show>
        <button
          type="button"
          class="icon-btn"
          aria-label={msg("options_delete_provider")}
          title={msg("options_delete_provider")}
          onClick={() => setConfirming(true)}
        >
          <Icon name="trash" size={17} />
        </button>
      </div>
      <Show when={confirming()}>
        <DeleteConfirm provider={props.provider} onCancel={() => setConfirming(false)} />
      </Show>
      <Connection provider={props.provider} />
      <Keys provider={props.provider} />
      <ModelsSection provider={catalog()} />
      <Advanced provider={props.provider} />
    </section>
  );
};

export const ProviderDetail: Component = () => {
  const options = useContext(OptionsContext);
  const provider = () => options.state.draft.providers.find((p) => p.id === options.state.selected);
  return (
    <Show
      when={provider()}
      keyed
      fallback={
        <section class="detail">
          <div class="empty">
            <p>{msg("options_no_providers")}</p>
            <button type="button" class="btn btn-primary" onClick={() => options.addProvider()}>
              <Icon name="plus" size={14} />
              {msg("options_add_provider")}
            </button>
          </div>
        </section>
      }
    >
      {(p) => <Detail provider={p} />}
    </Show>
  );
};
