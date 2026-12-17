// The extractor: Defuddle's synchronous parse, with async extractors off so it
// never calls third-party APIs (parseAsync fetches from Bilibili, YouTube,
// fxtwitter and others). Its cleaned HTML is parsed in an inert document,
// which runs no scripts and loads no images.
import Defuddle from "defuddle";

export type Extracted = {
  body: Element;
  title: string | null;
  byline: string | null;
  published: string | null;
  lang: string | null;
};

const nonEmpty = (value: string | undefined | null) => value?.trim() || null;

export function extract(doc: Document, view: typeof globalThis): Extracted {
  const result = new Defuddle(doc, { useAsync: false, url: doc.URL }).parse();
  const parsed = new view.DOMParser().parseFromString(result.content ?? "", "text/html");
  return {
    body: parsed.body,
    title: nonEmpty(result.title),
    byline: nonEmpty(result.author),
    published: nonEmpty(result.published),
    lang: nonEmpty(result.language),
  };
}
