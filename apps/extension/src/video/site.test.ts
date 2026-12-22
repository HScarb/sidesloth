import { afterEach, expect, test } from "vitest";
import { whenPlaced } from "./site";

afterEach(() => {
  document.body.replaceChildren();
});

test("on Bilibili the box stays out until the page has taken over its server-rendered markup", async () => {
  document.body.innerHTML =
    '<div id="app" data-server-rendered="true"><div class="right-container-inner">' +
    '<div class="up-panel-container"></div><div class="danmaku"></div></div></div>';
  const column = document.querySelector(".right-container-inner");
  const box = document.createElement("div");
  box.className = "box";
  const placed = whenPlaced("bilibili", box, new AbortController().signal);
  column?.append(document.createElement("i"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(box.isConnected).toBe(false);
  document.getElementById("app")?.removeAttribute("data-server-rendered");
  expect(await placed).toBe(true);
  expect([...(column?.children ?? [])].map((node) => node.className || node.tagName)).toEqual([
    "up-panel-container",
    "box",
    "danmaku",
    "I",
  ]);
});
