import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { loadDocument, type MarkdownDocument, saveDocument } from "../../markdown/document";
import Reader from "./Reader";

function article(count = 2): MarkdownDocument {
  const sections = Array.from({ length: count }, (_, i) => ({
    id: `sec-${i}`,
    title: `Chapter ${i}`,
    text: `## Chapter ${i}\n\n**Lighthouse** ![map](https://sea.test/map) [1](cite:1)`,
    anchor: { start: `Start ${i}`, end: `End ${i}` },
  }));
  const markdown = `${["# Coast", "https://sea.test/", ...sections.map((s) => s.text)].join("\n\n")}\n`;
  return {
    ref: { id: "v1", name: "Coast.md", kind: "extract", chars: markdown.length, sections: count },
    page: { title: "Coast", url: "https://sea.test/", tabId: 7 },
    documentId: "doc",
    snapshotId: "snapshot",
    sections,
    markdown,
  };
}

let dispose: () => void;
afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fakeBrowser.reset();
});

function mount(initial = article()) {
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  const [file, setFile] = createSignal(initial);
  const [recipient, setRecipient] = createSignal<string | undefined>("Service / One");
  const [canRead, setCanRead] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const actions = {
    onClose: vi.fn(),
    onAttach: vi.fn(),
    onOpen: vi.fn(),
    onCite: vi.fn(),
    onExtract: vi.fn(),
    onProcess: vi.fn(),
  };
  dispose = render(
    () => (
      <Reader
        {...actions}
        file={file()}
        recipient={recipient()}
        busy={busy()}
        canRead={canRead()}
      />
    ),
    document.body.appendChild(document.createElement("div")),
  );
  flush();
  return { ...actions, setFile, setRecipient, setCanRead, setBusy };
}

const item = (name: string) => document.querySelector<HTMLButtonElement>(`[data-document-${name}]`);
function click(name: string) {
  const button = item(name);
  expect(button, name).not.toBeNull();
  button?.click();
  flush();
}
function pressEscape() {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
  );
  flush();
}

test("preview uses safe Markdown; locating and attaching use the saved version, not the current tab", () => {
  const file = article();
  const actions = mount(file);
  expect(document.querySelector("article strong")?.textContent).toBe("Lighthouse");
  expect(document.querySelector("img, [data-cite]")).toBeNull();
  click("locate");
  expect(actions.onCite).toHaveBeenCalledWith(
    expect.objectContaining({
      ...file.page,
      documentId: file.documentId,
      snapshotId: file.snapshotId,
      anchor: file.sections[0]?.anchor,
    }),
  );
  click("attach");
  expect(actions.onAttach).toHaveBeenCalledExactlyOnceWith(file);
  expect(actions.onProcess).not.toHaveBeenCalled();
});

test("source, copy and download preserve the full Markdown including its source and line breaks", async () => {
  const file = article();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  mount(file);
  click("raw");
  expect(document.querySelector("pre")?.textContent).toBe(file.markdown);
  click("copy");
  click("export");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(file.markdown);
  expect(download.mock.contexts[0]).toMatchObject({ download: file.ref.name });
  const blob = create.mock.calls[0]?.[0] as Blob;
  expect(await blob.text()).toBe(file.markdown);
});

test("a repeated section title never hides the saved source from the preview", async () => {
  const { ref, page, documentId, snapshotId, sections } = article(1);
  const header = `# Coast\n\n${page.url}`;
  const saved = saveDocument({
    ref,
    page,
    documentId,
    snapshotId,
    header,
    sections: sections.map((section) => ({ ...section, text: "# Coast" })),
  });
  const file = await loadDocument(saved, ref.id);
  if (!file) throw new Error("Missing saved document");
  mount(file);
  expect(document.querySelector("article header")?.textContent).toContain(page.url);
  click("raw");
  expect(document.querySelector("pre")?.textContent).toBe(file.markdown);
});

test("long previews defer offscreen sections and source navigation targets the matching text", () => {
  const disconnect = vi.spyOn(IntersectionObserver.prototype, "disconnect");
  const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  mount(article(500));
  expect(document.querySelectorAll("article strong").length).toBeLessThan(10);
  click("raw");
  expect(disconnect).toHaveBeenCalledOnce();
  click("outline");
  expect(document.querySelectorAll("nav button").length).toBeLessThan(30);
  const pages = document.querySelector("nav select");
  if (!(pages instanceof HTMLSelectElement)) throw new Error("Missing chapter ranges");
  pages.selectedIndex = pages.options.length - 1;
  pages.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
  document.querySelector<HTMLButtonElement>("nav button:last-of-type")?.click();
  flush();
  expect(reveal.mock.contexts[0]).toMatchObject({
    textContent: expect.stringContaining("## Chapter 499\n"),
  });
  expect(document.querySelector("nav")).toBeNull();
});

test("a late clipboard rejection and pending approval do not follow a version switch", async () => {
  const pending = Promise.withResolvers<void>();
  vi.stubGlobal("navigator", { clipboard: { writeText: () => pending.promise } });
  const file = article();
  const actions = mount(file);
  click("copy");
  click("digest");
  actions.setFile({ ...file, ref: { ...file.ref, id: "v2", partial: "login" } });
  flush();
  pending.reject(new Error("Clipboard permission denied"));
  await Promise.resolve();
  flush();
  expect(item("confirm")).toBeNull();
  expect(item("supplement")).toBeNull();
  expect(document.body.textContent).not.toContain("md_reader_copy_failed");
  expect(document.body.textContent).toContain("md_reader_login");
  expect(actions.onProcess).not.toHaveBeenCalled();
});

test("Escape dismisses contents or a confirmation first, then returns to chat without attaching", () => {
  const actions = mount();
  expect(document.activeElement).toBe(item("close"));
  item("outline")?.focus();
  click("outline");
  expect(document.querySelector("nav")?.textContent).toContain("Chapter 1");
  pressEscape();
  expect(document.activeElement).toBe(item("outline"));
  click("digest");
  pressEscape();
  expect(item("confirm")).toBeNull();
  expect(actions.onClose).not.toHaveBeenCalled();
  pressEscape();
  expect(actions.onClose).toHaveBeenCalledOnce();
  expect(actions.onAttach).not.toHaveBeenCalled();
  expect(actions.onProcess).not.toHaveBeenCalled();
});

test("changing recipient invalidates the confirmation; only checked sections go to the new model", () => {
  const actions = mount();
  click("digest");
  expect(document.body.textContent).toContain("Service / One");
  expect(document.body.textContent).toContain("md_reader_digest_scope");
  actions.setRecipient("Service / Two");
  flush();
  expect(item("confirm")).toBeNull();
  click("digest");
  expect(document.body.textContent).toContain("Service / Two");
  const boxes = document.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
  for (const box of boxes) box.click();
  flush();
  expect(item("confirm")?.disabled).toBe(true);
  boxes[1]?.click();
  flush();
  expect(actions.onProcess).not.toHaveBeenCalled();
  click("confirm");
  expect(actions.onProcess).toHaveBeenCalledExactlyOnceWith("digest", ["sec-1"]);
});

test("the digest limit applies before confirming and a missing model cannot receive a file", () => {
  const actions = mount(article(13));
  click("digest");
  expect(document.querySelectorAll("input:checked")).toHaveLength(12);
  expect(document.querySelector<HTMLInputElement>("input[value='sec-12']")?.disabled).toBe(true);
  actions.setRecipient(undefined);
  flush();
  click("digest");
  expect(document.body.textContent).toContain("md_reader_no_model");
  expect(item("confirm")?.disabled).toBe(true);
  expect(actions.onProcess).not.toHaveBeenCalled();
});

test("supplement requires the original page and explicit approval; older versions stay accessible", () => {
  const file = article();
  file.ref.partial = "folded";
  const actions = mount(file);
  expect(document.body.textContent).toContain("md_reader_folded");
  click("supplement");
  expect(document.body.textContent).toContain("md_reader_supplement_scope");
  actions.setCanRead(false);
  flush();
  expect(item("confirm")).toBeNull();
  expect(item("supplement")).toBeNull();
  expect(document.body.textContent).toContain("md_reader_stale");
  expect(item("extract")?.disabled).toBe(true);
  actions.setCanRead(true);
  flush();
  click("supplement");
  expect(actions.onProcess).not.toHaveBeenCalled();
  click("confirm");
  expect(actions.onProcess).toHaveBeenCalledExactlyOnceWith("supplement");
  actions.setFile({ ...file, ref: { ...file.ref, kind: "digest", id: "v2", parentId: "v1" } });
  flush();
  expect(item("supplement")).toBeNull();
  click("previous");
  expect(actions.onOpen).toHaveBeenCalledWith("v1");
  click("extract");
  expect(actions.onExtract).toHaveBeenCalledOnce();
});
