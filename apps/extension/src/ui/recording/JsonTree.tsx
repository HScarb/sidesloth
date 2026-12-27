import { type Component, createSignal, Show } from "solid-js";
import { DetailList } from "./DetailList";

// Validate request bodies, but display the original tokens. Object.entries(JSON.parse(...))
// would lose duplicate keys, reorder numeric keys and round large integers.
export function isJsonContainer(text: string) {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

type Member = { key: string; value: string; comma: boolean };

// Only split the current level, and only as far as the reader has scrolled. The input
// is either validated JSON or the extension's own JSON.stringify output.
function* members(text: string): Generator<Member> {
  let start = 1;
  let depth = 0;
  let colon = -1;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
      }
    } else if (char === "[" || char === "{") depth++;
    else if (depth) {
      if (char === "]" || char === "}") depth--;
    } else if (char === ":") colon = i;
    else if (char === "," || i === text.length - 1) {
      const key = colon < 0 ? "" : text.slice(start, colon).trim();
      const value = text.slice(colon < 0 ? start : colon + 1, i).trim();
      if (value) yield { key, value, comma: char === "," };
      start = i + 1;
      colon = -1;
    }
  }
}

const JsonValue: Component<Member & { root?: boolean }> = (props) => {
  const [open, setOpen] = createSignal(() => !!props.root);
  const compound = () =>
    (props.value.startsWith("[") || props.value.startsWith("{")) &&
    !/^(?:\[\s*\]|\{\s*\})$/.test(props.value);
  const longString = () => props.value.startsWith('"') && props.value.length > 160;
  const key = () => (
    <Show when={props.key}>
      <span class="rec-json-key">{props.key}</span>
      {": "}
    </Show>
  );
  const comma = () => (props.comma ? "," : "");
  return (
    <div class="rec-json-node">
      <Show
        when={compound() || longString()}
        fallback={
          <div class="rec-json-leaf">
            {key()}
            <span class={props.value.startsWith('"') ? "rec-json-string" : "rec-json-literal"}>
              {props.value}
            </span>
            {comma()}
          </div>
        }
      >
        <button
          type="button"
          class={longString() && !open() ? "rec-json-folded" : undefined}
          aria-expanded={open() ? "true" : "false"}
          onClick={() => setOpen(!open())}
        >
          {key()}
          <Show
            when={compound()}
            fallback={
              <>
                <span class="rec-json-string">{props.value}</span>
                {comma()}
              </>
            }
          >
            {props.value[0]}
            <Show when={!open()}>
              …{props.value.at(-1)}
              {comma()}
            </Show>
          </Show>
        </button>
        <Show when={compound() && open()}>
          <div class="rec-json-children">
            <DetailList each={members(props.value)}>{(item) => <JsonValue {...item} />}</DetailList>
          </div>
          <div class="rec-json-end">
            {props.value.at(-1)}
            {comma()}
          </div>
        </Show>
      </Show>
    </div>
  );
};

export const JsonTree: Component<{ text: string }> = (props) => (
  <div class="rec-json" dir="ltr">
    <JsonValue root key="" value={props.text.trim()} comma={false} />
  </div>
);
