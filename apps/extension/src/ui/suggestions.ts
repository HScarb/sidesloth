import type { DraftFile } from "../chat/files";

/** Only the composition of the draft matters, never words supplied by a site. */
export function suggestions(
  context: {
    pages: number;
    current: boolean;
    excerpts: number;
    files: readonly Pick<DraftFile, "kind">[];
  },
  video?: "summary" | "chapter",
) {
  if (video) return ["detail", "checklist", "timestamps"] as const;
  if (context.excerpts > 1) return ["contrast", "merge", "common"] as const;
  if (context.excerpts) return ["explain", "translate", "points"] as const;
  if (context.files.length) {
    const has = (kind: DraftFile["kind"]) => context.files.some((file) => file.kind === kind);
    if (!has("pdf") && has("image")) return ["describe", "ocr", "structure"] as const;
    return ["document", "data", "checklist"] as const;
  }
  if (context.pages > 1) return ["table", "differences", "conclusions"] as const;
  // A lone reference is not the active tab: fixed summary would read the wrong page.
  if (context.pages) return [context.current ? "summary" : "page", "checklist", "compare"] as const;
  return [] as const;
}

export type Suggestion = ReturnType<typeof suggestions>[number];
