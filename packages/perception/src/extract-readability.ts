// Mozilla Readability on a clone of the document: it rewrites the tree it is
// given, and a cloned document has no browsing context, so nothing loads. The
// serializer hands back the cleaned element itself instead of an HTML string.
import { Readability } from "@mozilla/readability";
import { type Extractor, nonEmpty, UNAVAILABLE } from "./extract";

export const readability: Extractor = (doc, _view, article) => {
  const clone = doc.cloneNode(true) as Document;
  if (article) for (const el of clone.querySelectorAll(UNAVAILABLE)) el.remove();
  const result = new Readability<Node>(clone, { serializer: (node) => node }).parse();
  if (result?.content?.nodeType !== 1) return null;
  return {
    body: result.content as Element,
    title: nonEmpty(result.title),
    byline: nonEmpty(result.byline),
    published: nonEmpty(result.publishedTime),
    lang: nonEmpty(result.lang),
  };
};
