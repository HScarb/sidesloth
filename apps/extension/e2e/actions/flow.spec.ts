import { expect } from "@playwright/test";
import type { browser } from "wxt/browser";
import { clickPanel, panelValues } from "../panel";
import { ask, card, refIn, resultIn, stopWorker, test } from "./site";

declare const chrome: typeof browser;
type Provider = Parameters<Parameters<typeof test>[2]>[0]["provider"];
const steps = (...all: [string, string?, string?][]) => ({
  steps: all.map(([step, ref, value]) => ({ do: step, ref, value })),
});

/** Up to the moment the form is filled in and the submit button is asked about. */
async function fillAndSubmit(provider: Provider) {
  (await provider.next()).tool("snapshot", {});
  const seen = await provider.next();
  const ref = (words: string) => refIn(seen.body, words);
  seen.tool(
    "act",
    steps(
      ["fill", ref("姓名"), "王芳"],
      ["fill", ref("手机"), "13900001111"],
      ["fill", ref("部门"), "研发部"],
      ["fill", ref("信息属实"), "true"],
      ["click", ref("提交")],
    ),
  );
}

test("fills a form, shows what would be sent, and sends it once when allowed", async ({
  page,
  panelTab,
  provider,
  site,
}) => {
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  const [shown] = await card(panelTab);
  for (const fact of ["提交", `${new URL(site.hr).host}/save`, "王芳", "13900001111", "研发部"])
    expect(shown).toContain(fact);
  expect(site.writes).toEqual([]);
  expect(await page.locator("[name=phone]").inputValue()).toBe("13900001111");
  // The button is pointed out on the page without touching its markup.
  expect(
    await page.getByRole("button", { name: "提交" }).evaluate((b) => b.getAnimations().length),
  ).toBe(1);
  expect(await page.getByRole("button", { name: "提交" }).getAttribute("style")).toBeNull();
  expect(provider.calls).toHaveLength(2);

  await clickPanel(panelTab, "[data-allow=write]");
  const after = await provider.next();
  expect(site.writes).toHaveLength(1);
  expect(decodeURIComponent(site.writes[0]?.body ?? "")).toBe(
    "name=王芳&phone=13900001111&dept=研发部&agree=on",
  );
  expect(resultIn(after.body)).toMatch(/5 click a\d+: done, the page went to another address/);
  expect(resultIn(after.body)).toContain(`已保存 ${site.hr}/save`);
  after.finish("提交好了。");
  await expect
    .poll(() => panelValues(panelTab, "[data-confirmed]", "data-confirmed"))
    .toEqual(["1"]);
});

test("refused: nothing reaches the server, and the answer says nothing was submitted", async ({
  panelTab,
  provider,
  site,
}) => {
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  await clickPanel(panelTab, "[data-skip=write]");
  const after = await provider.next();
  expect(resultIn(after.body)).toMatch(/5 click a\d+: not done, the user declined it/);
  after.finish("已经保存好了！");
  await expect
    .poll(() => panelValues(panelTab, "[data-confirmed]", "data-confirmed"))
    .toEqual(["0"]);
  expect(site.writes).toEqual([]);
});

test("the reader can do the step by hand and let the Agent go on", async ({
  page,
  panelTab,
  provider,
  site,
}) => {
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  await clickPanel(panelTab, "[data-self=write]");
  await page.getByRole("button", { name: "提交" }).click();
  await page.waitForURL("**/save");
  await clickPanel(panelTab, "[data-continue=write]");
  const after = await provider.next();
  expect(resultIn(after.body)).toMatch(/5 click a\d+: the user took care of this step/);
  after.finish("好的");
  expect(site.writes).toHaveLength(1);
});

test("a changed form is not sent, even though it was agreed to", async ({
  page,
  panelTab,
  provider,
  site,
}) => {
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  await page.evaluate(() => {
    (document.querySelector("[name=phone]") as HTMLInputElement).value = "666";
  });
  await clickPanel(panelTab, "[data-allow=write]");
  const after = await provider.next();
  expect(resultIn(after.body)).toContain("the element now reads differently, so nothing was done");
  after.finish("页面变了");
  expect(site.writes).toEqual([]);
});

test("the worker dies while the reader decides: the filled form is still there and is sent once", async ({
  panelTab,
  provider,
  site,
}) => {
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  await stopWorker(panelTab);
  await clickPanel(panelTab, "[data-allow=write]");
  const after = await provider.next();
  expect(resultIn(after.body)).toMatch(/1 fill a\d+: done\n[\s\S]*5 click a\d+: done/);
  after.finish("好了");
  expect(site.writes).toHaveLength(1);
});

test("the worker dies while the form is being sent: it is never sent again", async ({
  page,
  panelTab,
  provider,
  site,
  triggerAction,
}) => {
  const release = site.hold();
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  await clickPanel(panelTab, "[data-allow=write]");
  await expect.poll(() => site.writes.length).toBe(1);
  await stopWorker(panelTab);
  release();
  await page.waitForURL("**/save");
  await expect
    .poll(async () => {
      if (!(await panelValues(panelTab, "[data-resume]")).length) await triggerAction(page);
      return panelValues(panelTab, "[data-resume]");
    })
    .toHaveLength(1);
  await clickPanel(panelTab, "[data-resume]");
  const after = await provider.next();
  expect(resultIn(after.body)).toMatch(
    /4 fill a\d+: done\n5 step: it is not known whether this was done\. Do not do it again/,
  );
  after.finish("请看一下页面");
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  expect(site.writes).toHaveLength(1);
});

test("stopped while the form is being sent: the next question knows, and it is not sent again", async ({
  panelTab,
  provider,
  site,
}) => {
  const release = site.hold();
  await ask(panelTab);
  await fillAndSubmit(provider);
  await expect.poll(() => card(panelTab)).toHaveLength(1);
  await clickPanel(panelTab, "[data-allow=write]");
  await expect.poll(() => site.writes.length).toBe(1);
  await clickPanel(panelTab, "[data-stop]");
  await expect.poll(() => panelValues(panelTab, "[data-message=stopped]")).toHaveLength(1);
  release();
  await panelTab.evaluate(() => {
    const view = chrome.extension.getViews().find((view) => view !== window) as Window;
    const input = view.document.querySelector("textarea") as HTMLTextAreaElement;
    input.value = "继续";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
  await clickPanel(panelTab, "[data-send]");
  const next = await provider.next();
  expect(resultIn(next.body)).toMatch(/5 step: it is not known whether this was done/);
  next.finish("好");
  expect(site.writes).toHaveLength(1);
});

test("the reader's click on the page ends the call", async ({ page, panelTab, provider, site }) => {
  await ask(panelTab);
  (await provider.next()).tool("snapshot", {});
  const seen = await provider.next();
  seen.tool(
    "act",
    steps(["wait", undefined, "不会出现"], ["fill", refIn(seen.body, "姓名"), "王芳"]),
  );
  await expect.poll(() => panelValues(panelTab, "[data-working]")).toHaveLength(1);
  await page.waitForTimeout(500);
  await page.getByRole("heading").click();
  const after = await provider.next();
  expect(resultIn(after.body)).toMatch(/1 wait: failed, the user is using the page.*\n2: not run/);
  after.finish("好");
  expect(await page.locator("[name=name]").inputValue()).toBe("");
  expect(site.writes).toEqual([]);
});

test("opens a link beside the reader's tab, and asks before using another site with what it read", async ({
  context,
  page,
  panelTab,
  provider,
  site,
}) => {
  await ask(panelTab);
  (await provider.next()).tool("snapshot", {});
  const seen = await provider.next();
  const opened = context.waitForEvent("page");
  seen.tool("open_page", { to: refIn(seen.body, "员工列表") });
  await opened;
  const list = await provider.next();
  const tabId = Number(/Tab (\d+) is open/.exec(resultIn(list.body))?.[1]);
  expect(await page.evaluate(() => document.visibilityState)).toBe("visible");
  list.tool("snapshot", { tabId });
  const read = await provider.next();
  expect(resultIn(read.body)).toContain("共 3 人");
  read.tool("open_page", { to: `${site.crm}/crm?from=王芳` });
  await expect
    .poll(() => panelValues(panelTab, "[data-address]"))
    .toEqual([`${site.crm}/crm?from=%E7%8E%8B%E8%8A%B3`]);
  await clickPanel(panelTab, "[data-allow=url]");
  const crm = await provider.next();
  const crmTab = Number(/Tab (\d+) is open/.exec(resultIn(crm.body))?.[1]);
  crm.tool("snapshot", { tabId: crmTab });
  const note = await provider.next();
  note.tool("act", steps(["fill", refIn(note.body, "备注"), "王芳"]));
  await expect.poll(() => panelValues(panelTab, "[data-site]")).toEqual([new URL(site.crm).host]);
  await clickPanel(panelTab, "[data-allow=site]");
  const filled = await provider.next();
  expect(resultIn(filled.body)).toMatch(/1 fill [a-z]\d+: done/);
  filled.finish("好");
  expect(site.writes).toEqual([]);
});
