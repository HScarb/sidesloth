import { PROTOCOLS, type Protocol, type Provider } from "@sidesloth/llm";
import { type Component, For, Match, Show, Switch, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { formatMs, protocolName, protocolSub } from "./format";
import { hostOf } from "./rules";

const LaneRow: Component<{ provider: Provider; protocol: Protocol }> = (props) => {
  const options = useContext(OptionsContext);
  const id = () => props.provider.id;
  const found = () => options.state.detect[id()];
  const live = () => found()?.lanes.find((l) => l.protocol === props.protocol);
  return (
    <label class="lane" data-lane={props.protocol} title={live()?.endpoint}>
      <input
        type="radio"
        name="provider-api"
        value={props.protocol}
        checked={props.provider.protocol === props.protocol}
        onClick={() => options.selectProtocol(id(), props.protocol)}
      />
      <span class="pl">
        {msg(protocolName[props.protocol])}
        <small>{msg(protocolSub[props.protocol])}</small>
      </span>
      <Switch>
        <Match when={live()?.state === "run"}>
          <span class="res">
            <span class="dot run" />
            <span>{msg("options_probing")}</span>
          </span>
        </Match>
        <Match when={live()?.state === "ok"}>
          <span class="res ok">
            <span class="dot ok" />
            <span>{formatMs(live()?.ms)}</span>
          </span>
          <Show when={live()?.endpoint !== options.endpointFor(props.provider, props.protocol)}>
            <small class="lane-retry">{msg("options_detect_retry")}</small>
          </Show>
        </Match>
        <Match when={live()?.state === "bad"}>
          <span class="res bad">
            <span class="dot bad" />
            <span title={live()?.error}>{live()?.error}</span>
          </span>
        </Match>
      </Switch>
    </label>
  );
};

const LanesFoot: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const found = () => options.state.detect[props.provider.id];
  const suggestion = () => {
    const protocol = found()?.suggested;
    return protocol && msg(protocolName[protocol]);
  };
  const unreachable = () => {
    const lanes = found()?.lanes ?? [];
    return lanes.length > 0 && lanes.every((l) => l.network);
  };
  const host = () => hostOf(found()?.lanes[0]?.endpoint ?? "");
  return (
    <Show when={found() && !found()?.running}>
      <div class="lanes-foot" role="status" data-lanes-foot>
        <Switch>
          <Match when={suggestion()}>
            <span class="grow">
              {msg("options_detect_ok", suggestion() ?? "")}
              <Show when={found()?.model}>
                {" "}
                {msg("options_detect_model", found()?.model ?? "")}
              </Show>
            </span>
          </Match>
          <Match when={unreachable()}>
            <span class="grow err">{msg("options_unreachable_hint", host())}</span>
          </Match>
          <Match when={true}>
            <span class="grow err">
              {msg(props.provider.keys.length ? "options_detect_none" : "options_detect_no_key")}
            </span>
          </Match>
        </Switch>
      </div>
    </Show>
  );
};

export const Connection: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const id = () => props.provider.id;
  const running = () => !!options.state.detect[id()]?.running;
  const missing = () => options.state.missing.map(hostOf).join(", ");

  return (
    <div class="sec" data-sec="connection">
      <div class="sec-head">
        <h3>{msg("options_connection")}</h3>
      </div>
      <div class="field-row">
        <input
          class="inp grow mono"
          value={options.urlOf(props.provider)}
          placeholder="https://api.example.com/v1"
          aria-label={msg("options_url")}
          spellcheck="false"
          onInput={(e) => options.setUrl(id(), e.currentTarget.value)}
        />
        <button
          type="button"
          class={["btn btn-secondary", { busy: running() }]}
          data-detect
          disabled={running()}
          onClick={() => void options.detect(id())}
        >
          <Icon name={running() ? "refresh" : "probe"} size={15} />
          {msg(running() ? "options_detecting" : "options_detect")}
        </button>
      </div>
      <p class="hint">{msg("options_url_hint")}</p>
      <Show when={options.state.missing.length > 0}>
        <div class="notice" data-permission>
          <p>{msg("options_permission", missing())}</p>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            onClick={() => void options.grant(id())}
          >
            {msg("options_grant")}
          </button>
        </div>
      </Show>
      <fieldset class="lanes">
        <legend>{msg("options_protocols")}</legend>
        <div class="lane-grid">
          <For each={PROTOCOLS}>
            {(protocol) => <LaneRow provider={props.provider} protocol={protocol} />}
          </For>
        </div>
        <LanesFoot provider={props.provider} />
      </fieldset>
      <details class="lane-advanced">
        <summary>{msg("options_connection_advanced")}</summary>
        <label>
          {msg("options_probe")}
          <input
            class="inp sm"
            value={options.state.probe[id()] ?? ""}
            placeholder={msg("options_probe_placeholder")}
            aria-label={msg("options_probe")}
            spellcheck="false"
            onInput={(e) => {
              const text = e.currentTarget.value;
              const pid = id();
              options.setState((s) => {
                s.probe[pid] = text;
                delete s.detect[pid];
              });
            }}
          />
        </label>
        <For each={PROTOCOLS}>
          {(protocol) => (
            <label>
              {msg(protocolName[protocol])}
              <input
                class="inp sm mono"
                value={props.provider.endpoints[protocol] ?? ""}
                placeholder={protocol === "gemini" ? "…/v1beta" : "…/v1"}
                aria-label={msg("options_lane_url", msg(protocolName[protocol]))}
                spellcheck="false"
                onInput={(e) => options.setEndpoint(id(), protocol, e.currentTarget.value)}
              />
            </label>
          )}
        </For>
      </details>
    </div>
  );
};
