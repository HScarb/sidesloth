// Imported first by every entry that uses zod. Zod's object schemas probe
// whether new Function works so they can compile a fast parser; extension
// pages forbid it by CSP, so turn the probe and the compiler off before any
// schema is built (they are built when their modules load).
import { config } from "zod/mini";

config({ jitless: true });
