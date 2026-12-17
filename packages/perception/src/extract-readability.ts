// Mozilla Readability on a clone of the document: it rewrites the tree it is
// given, and a cloned document has no browsing context, so nothing loads. The
// serializer hands back the cleaned element itself instead of an HTML string.
import { Readability } from "@mozilla/readability";
import { type Extractor, nonEmpty } from "./extract";

export const readability: Extractor = (doc) => {
  const clone = doc.cloneNode(true) as Document;
  const result = new Readability<Node>(clone, { serializer: (node) => node }).parse();
  const content = result?.content;
  if (!content || content.nodeType !== 1) return null;
  return {
    body: content as Element,
    title: nonEmpty(result.title),
    byline: nonEmpty(result.byline),
    published: nonEmpty(result.publishedTime),
    lang: nonEmpty(result.lang),
  };
};
