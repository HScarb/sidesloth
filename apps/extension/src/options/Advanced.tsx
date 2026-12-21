import type { Provider } from "@sidesloth/llm";
import { type Component, For, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";

export const Advanced: Component<{ provider: Provider }> = (props) => {
  const options = useContext(OptionsContext);
  const pid = () => props.provider.id;
  const setHeader = (index: number, field: "name" | "value", text: string) =>
    options.edit(pid(), (p) => {
      const header = p.headers[index];
      if (header) header[field] = text;
    });
  return (
    <div class="sec">
      <details class="adv" open={props.provider.headers.length > 0}>
        <summary>
          <span class="chev">
            <Icon name="right" size={14} />
          </span>
          <h3>{msg("options_advanced")}</h3>
        </summary>
        <div class="adv-body">
          <span class="adv-label">{msg("options_headers")}</span>
          <div>
            <div class="hdrs">
              <For each={props.provider.headers}>
                {(header, index) => (
                  <div class="hdr">
                    <input
                      class="inp sm mono"
                      value={header.name}
                      placeholder="Header-Name"
                      aria-label={msg("options_header_name")}
                      onInput={(e) => setHeader(index(), "name", e.currentTarget.value)}
                    />
                    <input
                      class="inp sm mono"
                      value={header.value}
                      placeholder={msg("options_header_value")}
                      aria-label={msg("options_header_value")}
                      onInput={(e) => setHeader(index(), "value", e.currentTarget.value)}
                    />
                    <button
                      type="button"
                      class="icon-btn icon-btn--sm"
                      aria-label={msg("options_header_delete")}
                      onClick={() => {
                        const at = index();
                        options.edit(pid(), (p) => {
                          p.headers = p.headers.filter((_, i) => i !== at);
                        });
                      }}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                )}
              </For>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-sm add-header"
              onClick={() => options.addHeader(pid())}
            >
              <Icon name="plus" size={14} />
              {msg("options_header_add")}
            </button>
            <p class="hint">{msg("options_headers_hint")}</p>
          </div>
        </div>
      </details>
    </div>
  );
};
