import { afterEach, expect, test, vi } from "vitest";
import { followColumn, whenPlaced } from "./site";

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each([
  ["youtube", 78, 614, 536],
  ["bilibili", 173, 657, 484],
] as const)(
  "%s fits the whole box beside the picture, independent of scroll",
  async (site, top, bottom, expected) => {
    vi.useFakeTimers();
    vi.stubGlobal("innerHeight", 900);
    vi.stubGlobal("scrollY", 100);
    document.body.innerHTML =
      site === "youtube"
        ? '<ytd-watch-flexy><div id="movie_player"><video></video></div><div id="secondary"></div></ytd-watch-flexy>'
        : '<div id="bilibili-player"><video></video></div><div class="right-container-inner"><div class="up-panel-container"></div></div>';
    const box = document.createElement("div");
    const page = new AbortController();
    try {
      await whenPlaced(site, box, page.signal);
      let left = 920;
      box.getBoundingClientRect = () => new DOMRect(left, top - scrollY, 350, 46);
      let edge: number = bottom;
      const picture = vi.fn(() => new DOMRect(0, 78 - scrollY, 900, edge - 78));
      for (const node of document.querySelectorAll("#movie_player, video"))
        node.getBoundingClientRect = picture;
      const limit = () => box.style.getPropertyValue("--summary-limit");
      followColumn(site, box, page.signal);
      vi.advanceTimersToNextFrame();
      expect(limit()).toBe(`${expected}px`);

      const resize = () => window.dispatchEvent(new Event("resize"));
      for (const [height, end, px] of [
        [900, 1200, 680],
        [700, 800, 700 - top - 16],
        [700, 200, 280],
        [250, 800, 220],
      ] as const) {
        vi.stubGlobal("innerHeight", height);
        edge = end;
        picture.mockClear();
        resize();
        resize();
        vi.advanceTimersToNextFrame();
        expect(picture).toHaveBeenCalledTimes(1);
        expect(limit()).toBe(`${px}px`);
      }
      left = 0;
      vi.stubGlobal("innerHeight", 720);
      resize();
      vi.advanceTimersToNextFrame();
      expect(limit()).toBe("396px");
      picture.mockClear();
      resize();
      page.abort();
      resize();
      vi.advanceTimersToNextFrame();
      expect(picture).not.toHaveBeenCalled();
    } finally {
      page.abort();
    }
  },
);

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
