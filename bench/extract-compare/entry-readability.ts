import type { ReadResult } from "@sidesloth/perception";
import { readPageWith } from "@sidesloth/perception/read";
import { readability } from "@sidesloth/perception/readability";

export const run = (doc: Document): Promise<ReadResult> => readPageWith(doc, readability);
