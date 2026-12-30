// Local stand-in for the X layout observed on 2026-12-30. The post and media
// ids deliberately differ, and adjacent ids would collide as JS numbers.
import { expect, type Page } from "@playwright/test";

export const DETAIL = "https://x.com/Finch/status/1900000000000000001";
export const HOME = "https://x.com/home";
const poster = (id: number) =>
  `https://pbs.twimg.com/amplify_video_thumb/180000000000000000${id}/img/a.jpg`;

const html = `<!doctype html><meta charset="utf-8"><title>Private page title</title>
<style>
  body { display:flex; gap:32px; margin:16px; justify-content:center }
  main { width:580px; padding-bottom:100vh } article { line-height:24px }
  video { display:block; width:100%; height:180px; background:#222 }
  aside { width:376px } aside > div { display:grid; gap:16px; position:sticky; top:8px }
  input { width:100%; height:40px } section { min-height:120px }
  @media(max-width:960px) { aside { display:none } }
</style>
<main>
  <article id="a"><a href="${DETAIL}">11:17</a> Private post text
    <a href="${DETAIL}/analytics">Views</a>
    <div role="group"><video poster="${poster(1)}" data-word="Juniper"></video></div>
  </article>
  <article id="b"><a href="/Pine/status/1900000000000000002">11:21</a> Private reply
    <div role="group"><video poster="${poster(2)}" data-word="Granite"></video></div>
  </article>
  <article><a href="/Elm/status/1900000000000000003">11:25</a>
    <article><video poster="${poster(3)}" data-word="Quoted"></video></article>
  </article>
  <article><a href="/Oak/status/1900000000000000004">11:26</a>
    <video poster="${poster(4)}"></video>
  </article>
</main>
<aside><div>
  <div><input role="combobox" aria-label="Search"></div>
  <section id="people"><a href="/Finch">Private bio</a></section>
  <section id="trends">Private recommendations</section>
</div></aside>
<script>
  // Eighty seconds of silent 8-bit mono PCM. A page-world duration getter
  // would leave the extension's isolated world with NaN and no real seek.
  const n = 8000 * 80;
  const src = URL.createObjectURL(new Blob([
    'RIFF', new Uint32Array([n + 36]), 'WAVEfmt ', new Uint32Array([16]),
    new Uint16Array([1, 1]), new Uint32Array([8000, 8000]), new Uint16Array([1, 8]),
    'data', new Uint32Array([n]), new Uint8Array(n).fill(128)
  ], { type: 'audio/wav' }));
  for (const video of document.querySelectorAll('video')) {
    video.src = src;
    if (!video.dataset.word) continue;
    const track = video.addTextTrack('subtitles', 'en (auto-generated)', 'en');
    track.mode = 'showing';
    for (let i = 0; i < 4; i++)
      track.addCue(new VTTCue(i * 20, (i + 1) * 20, '<c>' + video.dataset.word + ' line ' + i + '</c>'));
  }
</script>`;

export async function serveX(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route("https://x.com/**", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.fallback(),
  );
  await page.route("https://pbs.twimg.com/amplify_video_thumb/*/img/a.jpg", (route) =>
    route.request().resourceType() === "image" ? route.fulfill({ status: 204 }) : route.fallback(),
  );
}

export async function openX(page: Page, url: string) {
  await page.goto(url);
  await page.bringToFront();
  await expect(page.locator("#a video")).toHaveJSProperty("duration", 80);
  await expect(page.locator("#b video")).toHaveJSProperty("duration", 80);
}
