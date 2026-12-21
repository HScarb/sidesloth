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
  const saved = () => props.provider.endpoints[props.protocol];
  const url = () => live()?.endpoint ?? saved() ?? "";
  const isDefault = () => props.provider.protocol === props.protocol && !!saved();
  return (
    <div
      class={["lane", { dim: !url(), probing: live()?.state === "run" }]}
      data-lane={props.protocol}
    >
      <div class="pl">
        {msg(protocolName[props.protocol])}
        <small>{msg(protocolSub[props.protocol])}</small>
      </div>
      <Show
        when={options.state.manual[id()]}
        fallback={
          <Show when={url()} fallback={<div class="url none">{msg("options_not_configured")}</div>}>
            <div class="url mono" title={url()}>
              {url()}
            </div>
          </Show>
        }
      >
        <div class="url">
          <input
            class="inp sm mono"
            value={saved() ?? ""}
            placeholder={props.protocol === "gemini" ? "…/v1beta" : "…/v1"}
            aria-label={msg("options_lane_url", msg(protocolName[props.protocol]))}
            spellcheck="false"
            onInput={(e) => options.setEndpoint(id(), props.protocol, e.currentTarget.value)}
          />
        </div>
      </Show>
      <Switch fallback={<div class="res" />}>
        <Match when={live()?.state === "run"}>
          <div class="res">
            <span class="dot run" />
            <span>{msg("options_probing")}</span>
          </div>
        </Match>
        <Match when={live()?.state === "ok"}>
          <div class="res ok">
            <span class="dot ok" />
            <span>{formatMs(live()?.ms)}</span>
          </div>
        </Match>
        <Match when={live()?.state === "bad"}>
          <div class="res bad">
            <span class="dot bad" />
            <span title={live()?.error}>{live()?.error}</span>
          </div>
        </Match>
      </Switch>
      <div class="pick">
        <Show
          when={isDefault()}
          fallback={
            <Show when={saved() && !found()?.running}>
              <button
                type="button"
                class="setdef"
                onClick={() => {
                  const protocol = props.protocol;
                  options.edit(id(), (p) => {
                    p.protocol = protocol;
                  });
                }}
              >
                {msg("options_set_default")}
              </button>
            </Show>
          }
        >
          <span class="def-pill">{msg("options_default")}</span>
        </Show>
      </div>
    </div>
  );
};

const LanesFoot: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const found = () => options.state.detect[props.provider.id];
  const ok = () => found()?.lanes.filter((l) => l.state === "ok").length ?? 0;
  const unreachable = () => {
    const lanes = found()?.lanes ?? [];
    return lanes.length > 0 && lanes.every((l) => l.network);
  };
  const host = () => hostOf(found()?.lanes[0]?.endpoint ?? "");
  return (
    <Show when={found() && !found()?.running}>
      <div class="lanes-foot" data-lanes-foot>
        <Switch>
          <Match when={ok() > 0}>
            <span class="grow">
              {msg("options_detect_ok", String(ok()))}
              <Show when={found()?.model}>
                {" "}
                {msg("options_detect_model", found()?.model ?? "")}
              </Show>
            </span>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              onClick={() => {
                const pid = props.provider.id;
                options.setState((s) => {
                  delete s.detect[pid];
                });
              }}
            >
              {msg("options_dismiss")}
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-adopt
              disabled={found()?.adopted}
              onClick={() => options.adopt(props.provider.id)}
            >
              {msg(found()?.adopted ? "options_adopted" : "options_adopt")}
            </button>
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
  const url = () =>
    options.state.urls[id()] ?? props.provider.endpoints[props.provider.protocol] ?? "";
  const running = () => !!options.state.detect[id()]?.running;
  const missing = () => options.state.missing.map(hostOf).join(", ");

  return (
    <div class="sec" data-sec="connection">
      <div class="sec-head">
        <h3>{msg("options_connection")}</h3>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          onClick={() => {
            const pid = id();
            options.setState((s) => {
              s.manual[pid] = !s.manual[pid];
            });
          }}
        >
          {msg(options.state.manual[id()] ? "options_manual_done" : "options_manual")}
        </button>
      </div>
      <div class="field-row">
        <input
          class="inp grow mono"
          value={url()}
          placeholder="https://api.example.com/v1"
          aria-label={msg("options_url")}
          spellcheck="false"
          disabled={!!options.state.manual[id()]}
          onInput={(e) => options.setUrl(id(), e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void options.detect(id());
          }}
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
      <div class="field-row probe-row">
        <input
          class="inp sm grow"
          value={options.state.probe[id()] ?? ""}
          placeholder={msg("options_probe_placeholder")}
          aria-label={msg("options_probe")}
          spellcheck="false"
          onInput={(e) => {
            const text = e.currentTarget.value;
            const pid = id();
            options.setState((s) => {
              s.probe[pid] = text;
            });
          }}
        />
      </div>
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
      <div class="lanes">
        <For each={PROTOCOLS}>
          {(protocol) => <LaneRow provider={props.provider} protocol={protocol} />}
        </For>
        <LanesFoot provider={props.provider} />
      </div>
    </div>
  );
};
