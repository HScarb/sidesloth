import type { ReadResult } from "@sidesloth/perception";
import { readPageWith } from "@sidesloth/perception/read";
import { defuddle } from "./extract-defuddle";

export const run = (doc: Document): Promise<ReadResult> => readPageWith(doc, defuddle);
