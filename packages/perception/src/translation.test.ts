import { afterEach, expect, test, vi } from "vitest";
import { fixtureHtml, loadHtml } from "../test/fixtures";
import { readPage } from "./index";
import { measure } from "./scope";
import { isTranslationHost, markTranslationHost, observeTranslation } from "./translation";

const marker = "[data-sidesloth-translation]";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cleanup.splice(0).map((close) => close()));
});

// happy-dom doesn't lay out pages. Deliver only the intersections the test scrolls to.
function start(html: string) {
  const { document: doc, window } = loadHtml(html);
  const view = doc.defaultView as Window & typeof globalThis;
  const observed = new Set<Element>();
  let report: (el: Element, inside: boolean) => void = () => {};
  class Viewport {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      report = (target, isIntersecting) => callback([{ target, isIntersecting }]);
    }
    observe(el: Element) {
      observed.add(el);
    }
    unobserve(el: Element) {
      observed.delete(el);
    }
    disconnect() {
      observed.clear();
    }
  }
  Object.defineProperty(view, "IntersectionObserver", { value: Viewport });
  const box = new view.DOMRect(0, 0, 200, 20);
  vi.spyOn(view.Element.prototype, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(view.Range.prototype, "getBoundingClientRect").mockReturnValue(box);
  const roots = vi.spyOn(view.Element.prototype, "attachShadow");
  const change = vi.fn();
  const session = observeTranslation(doc, change);
  cleanup.push(async () => {
    session.dispose();
    await window.happyDOM.close();
  });
  const scroll = async (selector: string, inside = true) => {
    const elements = [...doc.querySelectorAll(selector)];
    expect(elements.length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(elements.every((el) => observed.has(el))).toBe(true));
    const before = change.mock.calls.length;
    for (const el of elements) report(el, inside);
    await vi.waitFor(() => expect(change.mock.calls.length).toBeGreaterThan(before));
  };
  const texts = () => session.visible().map((u) => u.text);
  return { doc, change, roots, observed, scroll, texts, ...session };
}

test("only intersecting MDN blocks are read, and a clean viewport is reusable", async () => {
  const page = start(fixtureHtml("en-mdn-using-fetch"));
  const heading = page.doc.querySelector("#locked_and_disturbed_streams") as Element;
  const far = vi.spyOn(heading, "checkVisibility");
  expect(page.visible()).toEqual([]);
  await page.scroll("h1");
  expect(page.texts()).toEqual(["Using the Fetch API"]);
  const first = page.visible()[0];
  const near = vi.spyOn(page.doc.querySelector("h1") as Element, "checkVisibility");
  expect(page.visible()[0]).toBe(first);
  expect(near).not.toHaveBeenCalled();
  expect(far).not.toHaveBeenCalled();
  await page.scroll("h1", false);
  expect(page.visible()).toEqual([]);
  await page.scroll("#locked_and_disturbed_streams");
  expect(page.texts()).toEqual(["Locked and disturbed streams"]);
  await page.scroll("h1");
  expect(page.visible()).toContain(first);
});

test.each([
  ["en-mdn-array", "Array"],
  ["en-mdn-html-elements", "HTML elements reference"],
] as const)("%s keeps the title and its translation together", async (name, title) => {
  const page = start(fixtureHtml(name));
  await page.scroll("h1");
  expect(page.texts()).toEqual([title]);
  page.visible()[0]?.show("标题");
  await vi.waitFor(() => expect(page.doc.querySelector(`h1 > ${marker}`)).not.toBeNull());
});

test("a README and comments keep nested prose separate from headings, lists and cells", async () => {
  const page = start(`<article class="markdown-body"><h2>Getting <i>started</i></h2>
    <p>See <a href="/docs">our guide</a>.<br>More below.</p>
    <ul><li>Outer item<ul><li>Child item</li></ul></li></ul>
    <blockquote><p>A quote.</p></blockquote><figure><figcaption>Figure one</figcaption></figure>
    <table><tr><th>Name</th><th>Details</th></tr><tr><td>First</td><td>A <b>description</b></td></tr></table>
    </article><div class="comment"><div><span>One comment.</span></div></div>`);
  await page.scroll("article,h2,p,li,blockquote,figcaption,th,td,div");
  expect(page.texts()).toEqual([
    "Getting started",
    "See our guide. More below.",
    "Outer item",
    "Child item",
    "A quote.",
    "Figure one",
    "Name",
    "Details",
    "First",
    "A description",
    "One comment.",
  ]);
  page
    .visible()
    .find((u) => u.text === "Outer item")
    ?.show("上层");
  await vi.waitFor(() => expect(page.doc.querySelector(`li > ${marker} + ul`)).not.toBeNull());
});

test("visual paragraphs keep their own text, soft breaks and trailing controls", async () => {
  const page =
    start(`<div>First<br>line<br> <br>Next <strong>part</strong>.<button>Save</button></div>
    <div><span style="display:block">First card</span><span style="display:block">Other card</span></div>`);
  await page.scroll("div");
  expect(page.texts()).toEqual(["First line", "Next part.", "First card", "Other card"]);
  for (const unit of page.visible()) unit.show(`译 ${unit.text}`);
  await vi.waitFor(() => expect(page.doc.querySelectorAll(marker)).toHaveLength(4));
  expect(page.doc.querySelector(`div > ${marker} + br`)).not.toBeNull();
  expect(page.doc.querySelector(`div > ${marker} + button`)).not.toBeNull();
  expect(page.doc.querySelectorAll(`div > span > ${marker}`)).toHaveLength(2);
});

test("translated cells do not consume the source node budget on revalidation", async () => {
  const page = start(`<div style="display:grid">${"<span>Cell</span>".repeat(172)}</div>`);
  await page.scroll("div");
  expect(page.visible()).toHaveLength(172);
  for (const unit of page.visible()) unit.show("单元格");
  await vi.waitFor(() => expect(page.doc.querySelectorAll(marker)).toHaveLength(172));
  await page.scroll("div");
  expect(page.doc.querySelectorAll(marker)).toHaveLength(172);
});

test("moving the same text into a label repositions its translation without a new request", async () => {
  const page = start("<div>Project details<button>Save</button></div>");
  await page.scroll("div");
  const [unit] = page.visible();
  unit?.show("项目详情");
  await vi.waitFor(() => expect(page.doc.querySelector(marker)).not.toBeNull());
  const host = page.doc.querySelector(marker);
  const label = page.doc.createElement("span");
  label.innerHTML = "<b>Project details</b><button>Share</button>";
  page.doc.querySelector("div")?.firstChild?.replaceWith(label);
  await vi.waitFor(() => expect(label.querySelector(`b + ${marker}`)).toBe(host));
  expect(page.visible()).toEqual([]);
  page.dispose();
  expect(page.doc.body.innerHTML).toBe(
    "<div><span><b>Project details</b><button>Share</button></span><button>Save</button></div>",
  );
});

test("linked headings, descriptions and navigation paragraphs are readable on their own", async () => {
  const page = start(
    `<nav><p>Menu</p></nav><a href="/eval"><h3>Score</h3><p>How scores work.</p></a>`,
  );
  await page.scroll("p,h3");
  expect(page.texts()).toEqual(["Menu", "Score", "How scores work."]);
});

test("navigation, linked cards and flex items each have one owner", async () => {
  const page = start(`<nav><button style="display:inline-flex">Models</button><a>AI Trends</a></nav>
    <a style="display:inline-flex"><svg></svg>Build Custom Evals</a>
    <a style="display:flex"><h3>Ability Index</h3><p>Evaluate this model.</p>
      <div style="display:flex"><span style="display:inline-flex">Business</span><span>Skills</span></div></a>
    <div style="display:flex">Showing<!-- --> results <button>Filter</button> today</div>
    <p>Read <a href="/" tabindex="0">this guide</a> now.</p><div style="display:grid">Grid text</div>`);
  await page.scroll("nav,button,a,h3,p,div");
  await vi.waitFor(() =>
    expect(page.texts()).toEqual([
      "Models",
      "AI Trends",
      "Build Custom Evals",
      "Ability Index",
      "Evaluate this model.",
      "Business",
      "Skills",
      "Showing results",
      "today",
      "Filter",
      "Read this guide now.",
    ]),
  );
  expect(
    page
      .visible()
      .filter((unit) => unit.allowUnchanged)
      .map((unit) => unit.text),
  ).toEqual(["Ability Index", "Business", "Skills"]);
  const link = page.doc.querySelector("p a") as Element;
  link.textContent = "the manual";
  await vi.waitFor(() => expect(page.texts()).toContain("Read the manual now."));
  link.setAttribute("role", "button");
  await vi.waitFor(() => expect(page.texts().slice(-3)).toEqual(["Read", "now.", "the manual"]));
});

test("changing adjacent prose moves a link between independent and sentence ownership", async () => {
  const page = start('<p><a href="/guide">the guide</a></p>');
  await page.scroll("p,a");
  expect(page.texts()).toEqual(["the guide"]);
  page.visible()[0]?.show("指南");
  await vi.waitFor(() => expect(page.doc.querySelector(`a > ${marker}`)).not.toBeNull());
  const p = page.doc.querySelector("p") as Element;
  p.prepend("Read ");
  await vi.waitFor(() => expect(page.texts()).toEqual(["Read the guide"]));
  expect(p.querySelector(marker)).toBeNull();
  p.firstChild?.remove();
  await vi.waitFor(() => expect(page.texts()).toEqual(["the guide"]));
});

test("forms expose their instructions, never fields or editing descendants", async () => {
  const page = start(`<form>Account<fieldset><legend>Profile</legend>
    <label for="email">Email address</label><input id="email" name="closest" value="secret">
    <label>Send<input name="childNodes" type="password" value="secret">a copy</label>
    <textarea>draft</textarea><select><option>choice</option></select><output>private</output>
    <div role="searchbox"><p>typing</p></div><button>Save</button></fieldset></form>`);
  await page.scroll("form,fieldset,legend,label,p,button");
  expect(page.texts()).toEqual(["Account", "Profile", "Email address", "Send", "a copy", "Save"]);
  for (const unit of page.visible()) unit.show("译文");
  await vi.waitFor(() =>
    expect(page.doc.querySelector(`label > ${marker} + input + ${marker}`)).not.toBeNull(),
  );
});

test("live feedback waits for a stable source, cancels stale replies and ignores announcement changes", async () => {
  const page = start(
    `<form><span role="alert">Initial</span><div contenteditable><p role="status">secret</p></div></form>`,
  );
  const alert = page.doc.querySelector("span") as Element;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await page.scroll("form,span,p");
    expect(page.texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(299);
    alert.textContent = "Account alex@example.com not found";
    await new Promise<void>((resolve) => page.change.mockImplementationOnce(resolve));
    await vi.advanceTimersByTimeAsync(299);
    expect(page.texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.texts()).toEqual(["Account alex@example.com not found"]);
    const [old] = page.visible();
    alert.setAttribute("aria-live", "polite");
    await page.scroll("span");
    expect(page.visible()[0]).toBe(old);
    alert.textContent = "Changed";
    old?.show("迟到");
    await page.scroll("span");
    expect(page.doc.querySelector(marker)).toBeNull();
    alert.remove();
    await page.scroll("form");
    await vi.advanceTimersByTimeAsync(300);
    expect(page.visible()).toEqual([]);
    page.dispose();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("visible interface copy is readable but hidden and editing text remains excluded", async () => {
  const page = start(`<nav><p>Menu</p></nav><div role="navigation"><p>Next</p></div>
    <form><p>Form label</p><textarea>Draft</textarea></form><div contenteditable><p>Editing</p></div>
    <div role="textbox"><p>Typing</p></div><div role="button"><p>Click</p></div>
    <div hidden><p>Hidden</p></div><p aria-hidden="true">Decoration</p><p style="opacity:0">Invisible</p>
    <details><summary>Expand</summary><p>Closed</p></details><pre><code>source code</code></pre>
    <p translate="no">Keep</p><p>123.4!</p><p><code>only_code</code></p>
    <p class="sr-only">Accessible hint</p><p class="visually-hidden">Hidden hint</p>
    <p>Public <span style="display:none">secret</span><span style="visibility:hidden">secret</span><span hidden>secret</span><button>Click</button><span contenteditable>Draft</span><span class="katex">formula</span><input type=password value="secret">words.</p>`);
  await page.scroll("div,p,button");
  expect(page.texts()).toEqual([
    "Menu",
    "Next",
    "Form label",
    "Click",
    "Public",
    "words.",
    "Click",
  ]);
  page.doc.querySelector("details")?.setAttribute("open", "");
  await vi.waitFor(() => expect(page.texts()).toContain("Closed"));
});

test("inline code and literal markers restore per block as plain text in closed roots", async () => {
  const page = start(
    `<article><p>Run <a href="#doc"><code>x &lt; y</code></a> then {{<i>0</i>}}.</p><p>Run <code>z<em hidden>secret</em></code> then {{42}}.</p></article>`,
  );
  const link = page.doc.querySelector("a");
  const original = page.doc.body.textContent;
  const size = measure(page.doc.body);
  const snapshot = await readPage(page.doc);
  expect(snapshot).toMatchObject({ ok: true, doc: { scope: "full" } });
  await page.scroll("p");
  expect(page.texts()).toEqual(Array(2).fill("Run {{0}} then {{1}}."));
  for (const unit of page.visible()) unit.show("<img src=x> {{1}}: {{0}}");
  expect(page.visible()).toEqual([]);
  await vi.waitFor(() => expect(page.doc.querySelectorAll(marker)).toHaveLength(2));
  const roots = page.roots.mock.results.map((result) => result.value as ShadowRoot);
  expect(roots.map((r) => r.textContent?.trim())).toEqual([
    "<img src=x> {{0}}: x < y",
    "<img src=x> {{42}}: z",
  ]);
  for (const root of roots) {
    expect(root.querySelector("img")).toBeNull();
    expect(root.host.shadowRoot).toBeNull();
    expect(root.host.localName).toBe("span");
    expect(isTranslationHost(root.host)).toBe(true);
    expect(isTranslationHost(root.host.cloneNode() as Element)).toBe(false);
  }
  expect(page.doc.body.textContent).toBe(original);
  expect(page.doc.querySelector("a")).toBe(link);
  expect(await readPage(page.doc)).toEqual(snapshot);
  expect(measure(page.doc.body)).toEqual(size);
});

test("a rewrite keeps units but invalidates changed code and removes stale translations", async () => {
  const page = start(`<p>Use <code>original</code>.</p><div>Old reply.</div>`);
  await page.scroll("p,div");
  const [code, reply] = page.visible();
  const div = page.doc.querySelector("div") as HTMLElement;
  const wrapped = page.doc.createElement("b");
  wrapped.textContent = "Old reply.";
  div.replaceChildren(wrapped);
  await page.scroll("div", false);
  await page.scroll("div");
  expect(page.visible()).toContain(reply);
  code?.show("运行 {{0}}");
  const source = page.doc.querySelector("code") as HTMLElement;
  source.textContent = "replacement";
  expect(code?.current()).toBe(false);
  reply?.show("旧回复");
  await vi.waitFor(() => expect(div.querySelector(marker)).not.toBeNull());
  expect(page.doc.querySelector(`p ${marker}`)).toBeNull();
  expect(page.visible()[0]).not.toBe(code);
  wrapped.firstChild?.replaceWith("New reply.");
  await vi.waitFor(() => expect(page.texts()).toContain("New reply."));
  expect(div.querySelector(marker)).toBeNull();
  expect(reply?.current()).toBe(false);
  reply?.show("late");
  page.dispose();
  expect(div.textContent).toBe("New reply.");
});

test("added blocks, eligibility changes and removal are tracked; shutdown cancels queued writes", async () => {
  const page = start("<article><p>Initial</p></article>");
  const article = page.doc.querySelector("article") as Element;
  const added = page.doc.createElement("p");
  added.textContent = "Added later";
  article.append(added);
  await page.scroll("p");
  expect(page.texts()).toEqual(["Initial", "Added later"]);
  const [first, later] = page.visible();
  page.change.mockClear();
  added.setAttribute("contenteditable", "true");
  expect(later?.current()).toBe(false);
  later?.show("不插入");
  await vi.waitFor(() => expect(page.change).toHaveBeenCalled());
  expect(page.texts()).toEqual(["Initial"]);
  expect(added.querySelector(marker)).toBeNull();
  added.removeAttribute("contenteditable");
  await vi.waitFor(() => expect(page.texts()).toContain("Added later"));
  first?.show("开始");
  await vi.waitFor(() => expect(article.querySelector(marker)).not.toBeNull());
  const removed = article.firstElementChild as Element;
  removed.remove();
  expect(first?.current()).toBe(false);
  await vi.waitFor(() => expect(page.observed.has(removed)).toBe(false));
  const queued = page.visible()[0];
  queued?.show("稍后");
  page.dispose();
  expect(page.observed.size).toBe(0);
  expect(page.visible()).toEqual([]);
  expect(queued?.current()).toBe(false);
  queued?.show("迟到");
  page.change.mockClear();
  added.textContent = "After shutdown";
  await new Promise<void>((resolve) =>
    page.doc.defaultView?.requestAnimationFrame(() => resolve()),
  );
  expect(page.change).not.toHaveBeenCalled();
  expect(page.doc.querySelector(marker)).toBeNull();
});

test("independent inline runs stay available, without reading edited offscreen blocks", async () => {
  const page = start("<article>Opening text.<p>Middle.</p>Closing text.</article>");
  await page.scroll("article,p");
  const [opening, closing] = page.visible();
  expect(page.texts()).toEqual(["Opening text.", "Closing text.", "Middle."]);
  opening?.show("开场");
  expect(page.visible()).toContain(closing);
  await vi.waitFor(() => expect(page.doc.querySelector(marker)).not.toBeNull());
  page.doc.querySelector("article")?.firstChild?.remove();
  await vi.waitFor(() => expect(page.doc.querySelector(marker)).toBeNull());
  expect(page.visible()).toContain(closing);
  expect(closing?.current()).toBe(true);
  await page.scroll("p", false);
  const middle = page.doc.querySelector("p") as Element;
  const read = vi.spyOn(middle, "checkVisibility");
  middle.textContent = "Edited while away.";
  await page.scroll("article", false);
  expect(read).not.toHaveBeenCalled();
  await page.scroll("p");
  expect(page.texts()).toEqual(["Edited while away."]);
});

test("a failed recheck retires the candidate even without a mutation record", async () => {
  const page = start("<p>Visible <span>temporary</span> words.</p>");
  await page.scroll("p");
  const [original] = page.visible();
  const label = page.doc.querySelector("span") as HTMLElement;
  vi.spyOn(label, "checkVisibility").mockReturnValue(false);
  expect(original?.current()).toBe(false);
  expect(page.visible()).not.toContain(original);
  await vi.waitFor(() => expect(page.texts()).toEqual(["Visible words."]));
});

test("moving a translated paragraph into an editor invalidates the result", async () => {
  const page = start("<p>Public post</p><section contenteditable></section>");
  await page.scroll("p");
  const [post] = page.visible();
  post?.show("帖子");
  await vi.waitFor(() => expect(page.doc.querySelector(marker)).not.toBeNull());
  const paragraph = page.doc.querySelector("p") as Element;
  page.doc.querySelector("section")?.append(paragraph);
  expect(post?.current()).toBe(false);
  await vi.waitFor(() => expect(page.doc.querySelector(marker)).toBeNull());
  expect(page.visible()).toEqual([]);
});

test("cleanup removes only our actual host, not a page copy or the caller's notice", async () => {
  const page = start("<p>Article</p>");
  const notice = page.doc.createElement("div");
  markTranslationHost(notice);
  page.doc.body.append(notice);
  expect(isTranslationHost(notice)).toBe(true);
  await page.scroll("p");
  page.visible()[0]?.show("文章");
  await vi.waitFor(() => expect(page.doc.querySelector(marker)).not.toBeNull());
  const host = page.doc.querySelector(marker) as Element;
  const copy = host.cloneNode(true) as Element;
  page.doc.body.append(copy);
  page.dispose();
  expect(host.isConnected).toBe(false);
  expect(copy.isConnected).toBe(true);
  expect(notice.isConnected).toBe(true);
});
