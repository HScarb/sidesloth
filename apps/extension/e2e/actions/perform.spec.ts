import type { Page } from "@playwright/test";
import type { PageStep } from "@sidesloth/actions";
import { type actorOn, expect, test } from "./actor-page";

type Actor = ReturnType<typeof actorOn>;
/** What the background does for one step, without the waiting. */
async function act(actor: Actor, step: PageStep, guard = true) {
  const prepared = await actor.ask({ type: "prepare", step, letter: "a" });
  if (!prepared.ok) return prepared;
  return actor.ask({ type: "perform", step, guard });
}
const logged = (page: Page) => page.evaluate(() => Reflect.get(window, "log") as string[]);
const LOG = "<script>window.log = [];</script>";

test("a click sends the whole sequence, to the innermost element, and checks a box once", async ({
  open,
  page,
}) => {
  const actor =
    await open(`${LOG}<button><b>Go</b></button><label><input type=checkbox> Agree</label>
    <script>
      for (const type of ["pointerover","pointerdown","mousedown","focusin","pointerup","mouseup","click"])
        document.querySelector("button").addEventListener(type, (e) => log.push(type + ":" + e.target.localName));
      document.querySelector("input").addEventListener("change", (e) => log.push("change:" + e.target.checked));
    </script>`);
  expect(await act(actor, { do: "click", ref: await actor.ref("Go") })).toEqual({ ok: true });
  expect(await logged(page)).toEqual([
    "pointerover:b",
    "pointerdown:b",
    "mousedown:b",
    "focusin:button",
    "pointerup:b",
    "mouseup:b",
    "click:b",
  ]);
  const agree = await actor.ref("Agree");
  await act(actor, { do: "fill", ref: agree, value: "true" });
  await act(actor, { do: "fill", ref: agree, value: "true" });
  expect((await logged(page)).slice(7)).toEqual(["change:true"]);
});

test("fill replaces text, picks options by their words and sets dates", async ({ open, page }) => {
  const actor =
    await open(`<form><input aria-label=Name value=old><textarea aria-label=Note></textarea>
    <select aria-label=State><option value=1>待付款<option value=2>已完成</select>
    <input type=date aria-label=Day><input type=number aria-label=Count><input aria-label=Locked readonly>
    </form>${LOG}<script>document.querySelector("form").addEventListener("change", (e) => log.push(e.target.ariaLabel));</script>`);
  const fill = async (name: string, value: string) =>
    act(actor, { do: "fill", ref: await actor.ref(`"${name}"`), value });
  await fill("Name", "王芳");
  await fill("Note", "one\ntwo");
  await fill("State", "已完成");
  await fill("Day", "2026-12-24");
  await fill("Count", "12");
  expect(
    await page
      .locator("input, textarea, select")
      .evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value)),
  ).toEqual(["王芳", "one\ntwo", "2", "2026-12-24", "12", ""]);
  expect(new Set(await logged(page))).toEqual(new Set(["Name", "Note", "State", "Day", "Count"]));
  expect(await fill("State", "没有")).toEqual({
    ok: false,
    error: "no-option",
    detail: ["待付款", "已完成"],
  });
  expect(await fill("Day", "tomorrow")).toMatchObject({ error: "bad-value" });
  expect(await fill("Locked", "x")).toMatchObject({ error: "read-only" });
  await fill("Name", "");
  expect(await page.locator("input").first().inputValue()).toBe("");
});

test("an unapproved submit is stopped however it is reached, an approved one goes through", async ({
  open,
  page,
}) => {
  const actor = await open(`<form action=/save><input aria-label=Name><button>Save</button></form>
    <button id=js onclick="document.forms[0].requestSubmit()">Script</button>${LOG}
    <script>document.forms[0].addEventListener("submit", (e) => { e.preventDefault(); log.push("sent"); });</script>`);
  for (const step of [
    { do: "click", ref: await actor.ref('button "Save"') },
    { do: "press", ref: await actor.ref('textbox "Name"'), value: "Enter" },
    { do: "click", ref: await actor.ref('button "Script"') },
  ] as const) {
    await act(actor, step);
    expect(await actor.ask({ type: "pulse" })).toMatchObject({ blocked: true, submitted: false });
    expect(await logged(page)).toEqual([]);
  }
  await act(actor, { do: "click", ref: await actor.ref('button "Save"') }, false);
  expect(await actor.ask({ type: "pulse" })).toMatchObject({ blocked: false, submitted: true });
  expect(await logged(page)).toEqual(["sent"]);
  // Once the tools are done the page is as it was.
  await actor.ask({ type: "end" });
  await page.getByText("Save").click();
  expect(await logged(page)).toEqual(["sent", "sent"]);
});

test("a form the browser refuses to send says which field is wrong", async ({ open }) => {
  const actor = await open(
    `<form action=/save><input aria-label=Phone required><button>Save</button></form>`,
  );
  await act(actor, { do: "click", ref: await actor.ref("Save") }, false);
  const { invalid, submitted } = await actor.ask({ type: "pulse" });
  expect(submitted).toBe(false);
  expect(invalid).toEqual([expect.stringMatching(/^"Phone": \S/)]);
});

test("an element that is gone, renamed, covered, hidden or disabled is never clicked", async ({
  open,
  page,
}) => {
  const actor =
    await open(`<button id=gone>Gone</button><button id=renamed>Before</button><button id=covered>Covered</button>
    <button id=hidden>Hidden</button><button id=off>Off</button>`);
  const refs = await Promise.all(
    ["Gone", "Before", "Covered", "Hidden", "Off"].map((name) => actor.ref(name)),
  );
  await page.evaluate(() => {
    const at = (id: string) => document.getElementById(id) as HTMLButtonElement;
    at("gone").remove();
    at("renamed").textContent = "After";
    at("hidden").style.visibility = "hidden";
    at("off").disabled = true;
    const { left, top, width, height } = at("covered").getBoundingClientRect();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div style="position:fixed;left:${left - 5}px;top:${top - 5}px;width:${width}px;height:${height + 10}px;padding-right:10px;background:red">Cookie notice</div>`,
    );
  });
  const errors = [];
  for (const ref of refs) errors.push(await act(actor, { do: "click", ref }));
  expect(errors).toEqual([
    { ok: false, error: "gone", detail: ['button "Gone"'] },
    { ok: false, error: "changed", detail: ['button "After"'] },
    { ok: false, error: "covered", detail: ["Cookie notice"] },
    { ok: false, error: "hidden", detail: [] },
    { ok: false, error: "disabled", detail: [] },
  ]);
});

test("the reader's own click or key stops the tools at once", async ({ open, page }) => {
  const actor = await open("<button>One</button><p>Text</p>");
  const step = { do: "click", ref: await actor.ref("One") } as const;
  expect(await act(actor, step)).toEqual({ ok: true });
  await page.getByText("Text").click();
  expect(await act(actor, step)).toMatchObject({ error: "user" });
  await actor.ask({ type: "end" });
  expect(await act(actor, step)).toEqual({ ok: true });
});

test("new-tab links are handed to the background, plain links go", async ({ open, page }) => {
  const actor = await open(`<a href="/a" target=_blank>New</a><a href="/b">Same</a>`);
  expect(await act(actor, { do: "click", ref: await actor.ref("New") })).toEqual({
    ok: true,
    open: "https://page.test/a",
  });
  await act(actor, { do: "click", ref: await actor.ref("Same") }).catch(() => undefined);
  await page.waitForURL("https://page.test/b");
});

test("facts tell a comment form from a search, and a link from a disguised button", async ({
  open,
}) => {
  const actor = await open(`
    <form id=s role=search><input name=q aria-label=Find><button>Search</button></form>
    <form id=c action="/post"><input name=q aria-label=Title><textarea aria-label=Body></textarea><button>Reply</button></form>
    <form id=m method=post action="/pay"><p>Total ¥444.00</p><input type=password aria-label=PIN value=1><button>确认</button></form>
    <a href="#">Hash</a><a href="/x" data-method=delete>Rails</a><a href="/y">Plain</a>
    <ul><li>SO-1 王芳 <button>删除</button></li></ul>`);
  const facts = async (name: string) => {
    const step = { do: "click", ref: await actor.ref(`"${name}"`) } as const;
    const prepared = await actor.ask({ type: "prepare", step, letter: "a" });
    if (!prepared.ok) throw new Error(prepared.error);
    return prepared.facts;
  };
  expect(await facts("Search")).toMatchObject({
    submitter: true,
    form: { search: true, enter: true },
  });
  expect(await facts("Reply")).toMatchObject({
    submitter: true,
    form: {
      search: false,
      action: "https://page.test/post",
      fields: [
        ["Title", ""],
        ["Body", ""],
      ],
    },
  });
  expect(await facts("确认")).toMatchObject({
    money: "¥444.00",
    form: { method: "post", fields: [["PIN", "••••••"]] },
  });
  expect(await facts("PIN")).toMatchObject({ secret: true });
  expect((await facts("Hash")).link).toBeNull();
  expect((await facts("Rails")).link).toBeNull();
  expect((await facts("Plain")).link).toBe("https://page.test/y");
  expect((await facts("删除")).row).toContain("SO-1 王芳");
});

test("scrolling moves the page or the container the element is in, and says when it is at the end", async ({
  open,
  page,
}) => {
  const actor =
    await open(`<div id=box style="height:200px;overflow:auto"><button>Top</button><div style="height:900px"></div></div>
    <div style="height:3000px"></div>`);
  const box = await actor.ref("Top");
  expect(await act(actor, { do: "scroll", ref: box, value: "bottom" })).toEqual({
    ok: true,
    edge: false,
  });
  expect(await act(actor, { do: "scroll", ref: box, value: "down" })).toEqual({
    ok: true,
    edge: true,
  });
  await act(actor, { do: "scroll", value: "down" });
  const at = await page.evaluate(() => [document.querySelector("#box")?.scrollTop, scrollY]);
  expect(at[0]).toBeGreaterThan(600);
  expect(at[1]).toBeGreaterThan(300);
});
