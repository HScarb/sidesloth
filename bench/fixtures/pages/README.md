# Page fixtures

Saved pages that tests, the extractor comparison, bench and eval read. They are served
locally (Playwright routes or happy-dom); nothing here is fetched from the network.

| File | Source | License | Used for |
| --- | --- | --- | --- |
| `zh-long-article.html` | Written for sidesloth; the town, library and people are fictional | Apache-2.0 | Long Chinese article (about 10,000 characters), page noise, a login form whose values must never be read |
| `zh-short-news.html` | Written for sidesloth in the layout of a news portal; fictional | Apache-2.0 | Short news page with heavy boilerplate |
| `en-mdn-using-fetch.html` | [MDN: Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch) | CC-BY-SA 2.5, Mozilla Contributors | English technical document with code |
| `en-mdn-html-elements.html` | [MDN: HTML elements reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements) | CC-BY-SA 2.5, Mozilla Contributors | Page whose content is mostly tables |
| `en-mdn-array.html` | [MDN: Array](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array) | CC-BY-SA 2.5, Mozilla Contributors | Very long page with many sections |

The MDN pages were saved on 2026-12-16 and passed through
[prepare-page.mjs](../prepare-page.mjs), which removes scripts, external stylesheets, frames and
remote media so loading them makes no requests. The text is otherwise unchanged; each file's
first line names its source and license.
