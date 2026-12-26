// Drives actor.js, one command at a time. The clock is here: a page that is
// not on screen has its own timers slowed down to one a second or less.
import type { ActorCommand, PageStep, Performed, Pulse, Write } from "@sidesloth/actions";
import {
  locatedSchema,
  performedSchema,
  preparedSchema,
  pulseSchema,
  viewResult,
} from "@sidesloth/actions/schema";
import type { AgentPage, Outcome, PageFailure, PageProblem } from "@sidesloth/core";
import { browser } from "wxt/browser";
import type * as z from "zod/mini";
import { timedOut, withDeadline } from "./page-access";

const TICK_MS = 100;
/** A page that never comes to rest, such as one with a running clock on it. */
const SETTLE_MS = 1500;
const STEADY_MS = 1000;
/** Pages in the background get their timers once a second, so their overlays take longer to go. */
const ASLEEP_MS = 4000;
const NAVIGATION_MS = 10_000;
/** After a run is over, how long to wait for the page to confirm that it has let go. */
const RELEASE_MS = 1000;
/** How far around the screen a change is looked for. */
const REACH = 3;

/** One run at a time works on a tab; the claim ends with the run. */
const owners = new Map<number, AbortSignal>();
export function claim(tabId: number, signal: AbortSignal) {
  const owner = owners.get(tabId);
  if (owner && owner !== signal && !owner.aborted) return false;
  owners.set(tabId, signal);
  return true;
}

const failure = (error: PageProblem): PageFailure => ({ ok: false, error, detail: [] });
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const statusOf = async (tabId: number) =>
  (await browser.tabs.get(tabId).catch(() => undefined))?.status;

/** Until the tab has loaded what it is loading, or for as long as a reader would wait. */
export async function waitLoaded(tabId: number, signal: AbortSignal) {
  for (let waited = 0; waited < NAVIGATION_MS; waited += TICK_MS) {
    signal.throwIfAborted();
    if ((await statusOf(tabId)) !== "loading") return;
    await sleep(TICK_MS);
  }
}

type Target = { tabId: number; documentId: string; url: string; title: string };

export function createAgentPage(
  target: Target,
  signal: AbortSignal,
  beforeAction?: (tabId: number) => Promise<void>,
): AgentPage {
  const { tabId, documentId } = target;
  let editor = false;

  async function tell(command: ActorCommand, until?: AbortSignal): Promise<unknown> {
    const run = () =>
      browser.scripting.executeScript({
        // Exactly this document: Chrome refuses when the tab has gone elsewhere.
        target: { tabId, documentIds: [documentId] },
        args: [command],
        func: (command: ActorCommand) =>
          (Reflect.get(globalThis, Symbol.for("sidesloth.actor")) as (c: ActorCommand) => unknown)(
            command,
          ),
      });
    const [main] = await withDeadline(run, until);
    return main?.result;
  }

  async function ask<T>(command: ActorCommand, schema: z.ZodMiniType<T>): Promise<T | PageFailure> {
    try {
      const parsed = schema.safeParse(await tell(command, signal));
      return parsed.success ? parsed.data : failure("lost");
    } catch (error) {
      signal.throwIfAborted();
      return failure(error === timedOut ? "no-answer" : "lost");
    }
  }

  /**
   * Gives an overlay on its way out the time to go. A click also waits until its
   * target stands still; typing does not, for some fields are never at rest.
   */
  async function steady(step: PageStep): Promise<PageFailure | null> {
    const aimed = step.do === "click" || step.do === "hover";
    let last = "";
    for (let waited = 0; ; waited += TICK_MS) {
      const found = await ask({ type: "locate", step }, locatedSchema);
      if (!found.ok && !["covered", "asleep", "hidden", "disabled"].includes(found.error))
        return found;
      const at = found.ok ? found.at.join() : "";
      if (at && (at === last || !aimed)) return null;
      const limit = !found.ok && found.error === "asleep" ? ASLEEP_MS : STEADY_MS;
      if (waited >= limit) return found.ok ? null : found;
      last = at;
      await sleep(TICK_MS);
    }
  }

  /** Waits for the changes a step sets off. null: the tab shows another document now. */
  async function settle(wasLoading: boolean): Promise<Pulse | PageFailure | null> {
    let last = -1;
    for (let waited = TICK_MS; ; waited += TICK_MS) {
      await sleep(TICK_MS);
      const pulse = await ask({ type: "pulse" }, pulseSchema);
      if ("ok" in pulse) return pulse.error === "lost" ? null : pulse;
      if (pulse.touched || pulse.blocked) return pulse;
      const loading = !wasLoading && (await statusOf(tabId)) === "loading";
      const quiet = (pulse.mutations === last && !pulse.moving) || waited >= SETTLE_MS;
      if (loading ? waited >= NAVIGATION_MS : quiet) return pulse;
      last = pulse.mutations;
    }
  }

  async function waitFor(text: string): Promise<Outcome> {
    let last = -1;
    for (let waited = 0; waited <= NAVIGATION_MS; waited += TICK_MS * 2) {
      const pulse = await ask({ type: "pulse" }, pulseSchema);
      if ("ok" in pulse) return pulse;
      if (pulse.touched) return failure("user");
      if (pulse.mutations !== last) {
        last = pulse.mutations;
        if (await tell({ type: "has", text }, signal).catch(() => false))
          return { ok: true, moved: false, pulse };
      }
      signal.throwIfAborted();
      await sleep(TICK_MS * 2);
    }
    return failure("not-seen");
  }

  async function perform(
    step: PageStep,
    { guard }: { guard: boolean },
    write: Write = editor && step.do === "fill" ? "select" : "insert",
    waited = 0,
  ): Promise<Outcome> {
    if (beforeAction) await beforeAction(tabId);
    if (step.do === "wait" && step.value) return waitFor(step.value);
    const wasLoading = (await statusOf(tabId)) === "loading";
    const result: Performed | PageFailure = await ask(
      { type: "perform", step, guard, write },
      performedSchema,
    );
    if (!result.ok && ["covered", "asleep"].includes(result.error) && waited < ASLEEP_MS) {
      await sleep(TICK_MS * 5);
      return perform(step, { guard }, write, waited + TICK_MS * 5);
    }
    if (!result.ok && result.error !== "lost") return result;
    if (result.ok && result.open) return { ...result, moved: false, pulse: null };
    const pulse = result.ok ? await settle(wasLoading) : null;
    if (pulse && "ok" in pulse) return pulse;
    if (!pulse) {
      await waitLoaded(tabId, signal);
      return { ok: true, moved: true, pulse: null };
    }
    if (write === "select") return perform(step, { guard }, "insert");
    const was = result.ok ? result.was : undefined;
    // Only when nothing at all arrived: trying again otherwise would write it twice.
    const untouched = editor && was !== undefined && pulse.value === was && was !== step.value;
    if (untouched && write === "insert") return perform(step, { guard }, "paste");
    return { ...result, ok: true, moved: false, pulse };
  }

  return {
    ...target,
    view: ({ letter, find, within }) =>
      ask({ type: "view", letter, find, within }, viewResult) as ReturnType<AgentPage["view"]>,
    after: (letter) =>
      ask({ type: "view", letter, reach: REACH }, viewResult) as ReturnType<AgentPage["after"]>,
    async prepare(step, letter) {
      const unreachable = await steady(step);
      if (unreachable) return unreachable;
      const prepared = await ask({ type: "prepare", step, letter }, preparedSchema);
      if (prepared.ok) editor = prepared.facts.text === "editor";
      return prepared;
    },
    perform,
    async shown() {
      await tell({ type: "shown" }, signal).catch(() => undefined);
    },
    async release(mark) {
      const over = tell(mark === undefined ? { type: "end" } : { type: "mark", ref: mark });
      await Promise.race([over.catch(() => undefined), sleep(RELEASE_MS)]);
    },
  };
}
