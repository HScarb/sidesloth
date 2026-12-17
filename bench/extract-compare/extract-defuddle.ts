// Defuddle's synchronous parse with async extractors off, so it never calls
// third-party APIs (parseAsync fetches from Bilibili, YouTube, fxtwitter and
// others). Its HTML output is parsed in an inert DOMParser document.

import { type Extractor, nonEmpty } from "@sidesloth/perception/extract";
import Defuddle from "defuddle";

export const defuddle: Extractor = (doc, view) => {
  const result = new Defuddle(doc, { useAsync: false, url: doc.URL }).parse();
  const parsed = new view.DOMParser().parseFromString(result.content ?? "", "text/html");
  return {
    body: parsed.body,
    title: nonEmpty(result.title),
    byline: nonEmpty(result.author),
    published: nonEmpty(result.published),
    lang: nonEmpty(result.language),
  };
};
