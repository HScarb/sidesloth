// Widgets people really build pages with, each next to what it thinks its
// value is. The action tools are tested against these, in
// apps/extension/e2e/actions/components.spec.ts.
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import MuiAutocomplete from "@mui/material/Autocomplete";
import MuiCheckbox from "@mui/material/Checkbox";
import MuiMenuItem from "@mui/material/MenuItem";
import MuiTextField from "@mui/material/TextField";
import * as RadixCheckbox from "@radix-ui/react-checkbox";
import * as RadixDialog from "@radix-ui/react-dialog";
import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import * as RadixSelect from "@radix-ui/react-select";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Checkbox as AntCheckbox,
  Input as AntInput,
  Modal as AntModal,
  Select as AntSelect,
} from "antd";
import { EditorView, minimalSetup } from "codemirror";
import { $getRoot } from "lexical";
import Quill from "quill";
import { createElement as h, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createEditor, Node as SlateNode } from "slate";
import { Editable, Slate, withReact } from "slate-react";

const FRUIT = ["Apple", "Banana", "Cherry"];

/** Shows the value the component itself holds, which is what the reader's click would have set. */
function Case({ id, initial, children }) {
  const [value, set] = useState(initial);
  return h(
    "section",
    { id },
    children(value, set),
    h("output", { "data-value": id }, JSON.stringify(value)),
  );
}

const plain = {
  input: [
    "",
    (v, set) =>
      h("input", { "aria-label": "plain input", value: v, onChange: (e) => set(e.target.value) }),
  ],
  textarea: [
    "",
    (v, set) =>
      h("textarea", {
        "aria-label": "plain textarea",
        value: v,
        onChange: (e) => set(e.target.value),
      }),
  ],
  checkbox: [
    false,
    (v, set) =>
      h("input", {
        type: "checkbox",
        "aria-label": "plain checkbox",
        checked: v,
        onChange: (e) => set(e.target.checked),
      }),
  ],
  select: [
    "",
    (v, set) =>
      h(
        "select",
        { "aria-label": "plain select", value: v, onChange: (e) => set(e.target.value) },
        ["", ...FRUIT].map((f) => h("option", { key: f, value: f }, f || "None")),
      ),
  ],
};

const radix = {
  "radix-checkbox": [
    false,
    (v, set) =>
      h(
        RadixCheckbox.Root,
        { "aria-label": "radix checkbox", checked: v, onCheckedChange: set },
        h(RadixCheckbox.Indicator, null, "✓"),
      ),
  ],
  "radix-select": [
    "",
    (v, set) =>
      h(
        RadixSelect.Root,
        { value: v, onValueChange: set },
        h(
          RadixSelect.Trigger,
          { "aria-label": "radix select" },
          h(RadixSelect.Value, { placeholder: "Pick" }),
        ),
        h(
          RadixSelect.Portal,
          null,
          h(
            RadixSelect.Content,
            null,
            h(
              RadixSelect.Viewport,
              null,
              FRUIT.map((f) =>
                h(RadixSelect.Item, { key: f, value: f }, h(RadixSelect.ItemText, null, f)),
              ),
            ),
          ),
        ),
      ),
  ],
  "radix-menu": [
    "",
    (_, set) =>
      h(
        RadixMenu.Root,
        null,
        h(RadixMenu.Trigger, null, "radix menu"),
        h(
          RadixMenu.Portal,
          null,
          h(
            RadixMenu.Content,
            null,
            FRUIT.map((f) => h(RadixMenu.Item, { key: f, onSelect: () => set(f) }, f)),
          ),
        ),
      ),
  ],
  "radix-dialog": [
    "",
    (v, set) =>
      h(
        RadixDialog.Root,
        null,
        h(RadixDialog.Trigger, null, "radix dialog"),
        h(
          RadixDialog.Portal,
          null,
          h(RadixDialog.Overlay, {
            style: { position: "fixed", inset: 0, background: "rgb(0 0 0 / 30%)" },
          }),
          h(
            RadixDialog.Content,
            {
              style: { position: "fixed", top: 80, left: 80, background: "white", padding: 20 },
              "aria-describedby": undefined,
            },
            h(RadixDialog.Title, null, "Edit"),
            h("input", {
              "aria-label": "radix dialog input",
              value: v,
              onChange: (e) => set(e.target.value),
            }),
            h(RadixDialog.Close, null, "Close"),
          ),
        ),
      ),
  ],
};

function AntDialog({ v, set }) {
  const [open, setOpen] = useState(false);
  return h(
    "div",
    null,
    h("button", { type: "button", onClick: () => setOpen(true) }, "antd modal"),
    h(
      AntModal,
      { open, title: "Edit", onCancel: () => setOpen(false), onOk: () => setOpen(false) },
      h(AntInput, {
        "aria-label": "antd modal input",
        value: v,
        onChange: (e) => set(e.target.value),
      }),
    ),
  );
}
const options = FRUIT.map((value) => ({ value, label: value }));
const antd = {
  "antd-input": [
    "",
    (v, set) =>
      h(AntInput, { "aria-label": "antd input", value: v, onChange: (e) => set(e.target.value) }),
  ],
  "antd-checkbox": [
    false,
    (v, set) =>
      h(AntCheckbox, { checked: v, onChange: (e) => set(e.target.checked) }, "antd checkbox"),
  ],
  "antd-select": [
    "",
    (_, set) =>
      h(AntSelect, {
        "aria-label": "antd select",
        options,
        onChange: set,
        style: { width: 200 },
        placeholder: "Pick",
      }),
  ],
  "antd-modal": ["", (v, set) => h(AntDialog, { v, set })],
};

const mui = {
  "mui-input": [
    "",
    (v, set) =>
      h(MuiTextField, { label: "mui input", value: v, onChange: (e) => set(e.target.value) }),
  ],
  "mui-checkbox": [
    false,
    (v, set) =>
      h(MuiCheckbox, {
        slotProps: { input: { "aria-label": "mui checkbox" } },
        checked: v,
        onChange: (e) => set(e.target.checked),
      }),
  ],
  "mui-select": [
    "",
    (v, set) =>
      h(
        MuiTextField,
        {
          select: true,
          label: "mui select",
          value: v,
          onChange: (e) => set(e.target.value),
          sx: { width: 200 },
        },
        FRUIT.map((f) => h(MuiMenuItem, { key: f, value: f }, f)),
      ),
  ],
  "mui-autocomplete": [
    null,
    (v, set) =>
      h(MuiAutocomplete, {
        options: FRUIT,
        value: v,
        onChange: (_, next) => set(next),
        sx: { width: 240 },
        renderInput: (props) => h(MuiTextField, { ...props, label: "mui autocomplete" }),
      }),
  ],
};

function Lexical({ set }) {
  const config = {
    namespace: "case",
    onError: (e) => {
      throw e;
    },
  };
  return h(
    LexicalComposer,
    { initialConfig: config },
    h(PlainTextPlugin, {
      contentEditable: h(ContentEditable, {
        "aria-label": "lexical editor",
        "aria-placeholder": "Write",
        placeholder: h("div", null, "Write"),
      }),
      ErrorBoundary: LexicalErrorBoundary,
    }),
    h(OnChangePlugin, { onChange: (state) => state.read(() => set($getRoot().getTextContent())) }),
  );
}
function TipTap({ set }) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: "<p>old</p>",
    editorProps: { attributes: { "aria-label": "tiptap editor", role: "textbox" } },
    onUpdate: ({ editor }) => set(editor.getText({ blockSeparator: "\n" })),
  });
  return h(EditorContent, { editor });
}
function SlateEditor({ set }) {
  const editor = useMemo(() => withReact(createEditor()), []);
  const [initialValue] = useState([{ type: "paragraph", children: [{ text: "old" }] }]);
  return h(
    Slate,
    {
      editor,
      initialValue,
      onChange: (value) => set(value.map((n) => SlateNode.string(n)).join("\n")),
    },
    h(Editable, { "aria-label": "slate editor" }),
  );
}
/** Editors that take an element rather than React. */
function Mounted({ mount }) {
  const ref = useRef(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    mount(ref.current);
  }, [mount]);
  return h("div", { ref });
}
const quill = (set) => (element) => {
  const editor = new Quill(element);
  editor.root.setAttribute("aria-label", "quill editor");
  editor.on("text-change", () => set(editor.getText().trimEnd()));
};
const codemirror = (set) => (parent) =>
  new EditorView({
    doc: "old",
    parent,
    extensions: [
      minimalSetup,
      EditorView.contentAttributes.of({ "aria-label": "codemirror editor" }),
      EditorView.updateListener.of((u) => u.docChanged && set(u.state.doc.toString())),
    ],
  });
const editors = {
  lexical: ["", (_, set) => h(Lexical, { set })],
  tiptap: ["old", (_, set) => h(TipTap, { set })],
  slate: ["old", (_, set) => h(SlateEditor, { set })],
  quill: ["", (_, set) => h(Mounted, { mount: useMemo(() => quill(set), [set]) })],
  codemirror: ["old", (_, set) => h(Mounted, { mount: useMemo(() => codemirror(set), [set]) })],
};

const all = { ...plain, ...radix, ...antd, ...mui, ...editors };
createRoot(document.getElementById("root")).render(
  Object.entries(all).map(([id, [initial, children]]) =>
    h(Case, { key: id, id, initial, children }),
  ),
);
