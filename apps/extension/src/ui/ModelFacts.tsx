import {
  contextWindowOf,
  imageSupport,
  type Model,
  type ModelStatus,
  type Provider,
  reasoningSupport,
  toolSupport,
} from "@sidesloth/llm/settings";
import { type Component, createMemo, Show } from "solid-js";
import { Icon } from "./Icon";
import { msg } from "./i18n";
import { formatTokens } from "./model-format";

const Capability: Component<{
  label: string;
  icon: "tools" | "image" | "thought";
  value: boolean | undefined;
}> = (props) => {
  const title = () =>
    `${props.label}: ${msg(props.value === undefined ? "options_unknown" : props.value ? "options_tri_yes" : "options_tri_no")}`;
  return (
    <span
      class={[
        "cap-icon",
        { unsupported: props.value === false, unknown: props.value === undefined },
      ]}
      role="img"
      title={title()}
      aria-label={title()}
    >
      <Icon name={props.icon} size={15} />
      <Show when={props.value === undefined}>?</Show>
    </span>
  );
};

export const ModelFacts: Component<{
  provider: Provider;
  model: Model;
  status: ModelStatus | undefined;
  picker?: boolean;
}> = (props) => {
  const context = createMemo(() => contextWindowOf(props.model));
  const tools = createMemo(() => toolSupport(props.model, props.status, props.provider));
  const length = () => `${msg("options_context_window")}: ${context() ?? msg("options_unknown")}`;
  return (
    <span class="model-facts">
      <span class="context-length" role="img" title={length()} aria-label={length()}>
        {formatTokens(context()) || "?"}
      </span>
      <Capability icon="tools" label={msg("options_tools")} value={tools()} />
      <Capability icon="image" label={msg("options_images")} value={imageSupport(props.model)} />
      <Capability
        icon="thought"
        label={msg("options_reasoning")}
        value={reasoningSupport(props.model)}
      />
      <Show when={props.picker && tools() === false}>
        <span class="qa-only" title={msg("menu_qa_only_hint")}>
          {msg("menu_qa_only")}
        </span>
      </Show>
    </span>
  );
};
