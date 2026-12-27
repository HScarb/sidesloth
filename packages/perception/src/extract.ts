// What an extractor hands to block conversion: the cleaned content as an
// element in an inert document (no scripts run, no images load) plus metadata.
export type Extracted = {
  body: Element;
  title: string | null;
  byline: string | null;
  published: string | null;
  lang: string | null;
};

/** Returns null when it finds no article; readPage then falls back to reading text. */
export type Extractor = (
  doc: Document,
  view: typeof globalThis,
  article?: boolean,
) => Extracted | null;

export const UNAVAILABLE = 'details:not([open]),[hidden],[aria-hidden="true"],[inert]';

export const nonEmpty = (value: string | undefined | null) => value?.trim() || null;
