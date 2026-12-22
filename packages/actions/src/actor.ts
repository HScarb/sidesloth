// The injected end of the action tools. It answers one command at a time and
// keeps nothing but numbers for elements; the background holds the plan, the
// clock and the record of what was done.
import { named, safeValue } from "./describe";
import { boxOf, cut, documentsIn, isAlive, isAway, isRendered } from "./dom";
import { factsOf } from "./facts";
import { nameOf, roleOf, subjectOf, textOf } from "./names";
import { activeIn, click, fail, fill, hover, press, reach, scroll } from "./perform";
import { createRefs } from "./refs";
import { takeView } from "./snapshot";
import type {
  ActorCommand,
  Failure,
  Located,
  PageStep,
  Performed,
  Prepared,
  Pulse,
  Write,
} from "./types";

/** How far around the screen changes are looked for: things that only moved are not news. */
const REACH = 3;
/** A stopped worker cannot say goodbye. */
const IDLE_MS = 20_000;
const MARK_MS = 60_000;

export function createActor(doc: Document) {
  const refs = createRefs();
  let session: ReturnType<typeof listen> | undefined;
  let field: Element | null = null;
  let marked: Animation | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;

  function end() {
    clearTimeout(idle);
    session?.stop();
    session = undefined;
    field = null;
    marked?.cancel();
    marked = undefined;
  }
  function begin() {
    session ??= listen(doc);
    clearTimeout(idle);
    idle = setTimeout(end, IDLE_MS);
    return session;
  }

  function find(step: PageStep): Element | Failure | null {
    if (step.ref === undefined) return step.do === "press" ? (activeIn(doc) ?? doc.body) : null;
    const entry = refs.find(step.ref);
    if (!entry || !isAlive(entry.element)) {
      const shown = refs.shown(step.ref);
      return fail("gone", shown ? [`${shown.role} ${JSON.stringify(shown.name)}`] : []);
    }
    const now = named(entry.element);
    if (now.role !== entry.shown.role || now.name !== entry.shown.name)
      return fail("changed", [`${now.role} ${JSON.stringify(now.name)}`]);
    return entry.element;
  }

  /** Finds the element, brings it on screen and checks that a hand could reach it. */
  function locate(step: PageStep): { element: Element | null; at: [number, number] } | Failure {
    if (begin().touched) return fail("user");
    const element = find(step);
    if (element && "ok" in element) return element;
    const free = step.do === "scroll" || step.do === "wait";
    if (!element || free) {
      if (!element && !free) return fail("no-ref");
      return { element, at: [0, 0] };
    }
    const box = element.getBoundingClientRect();
    if (!isRendered(element, { visibilityProperty: true }) || !box.width || !box.height)
      return fail("hidden");
    const { innerHeight, innerWidth } = element.ownerDocument.defaultView ?? window;
    const inside =
      box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
    if (!inside || element.ownerDocument !== doc)
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    if (step.do !== "hover" && factsOf(element).disabled) return fail("disabled");
    const point = step.ref === undefined ? null : reach(element);
    if (point && !("hit" in point))
      return fail(doc.hidden ? "asleep" : "covered", [cut(nameOf(point) || textOf(point), 80)]);
    const { left, top } = element.getBoundingClientRect();
    return { element, at: [Math.round(left), Math.round(top)] };
  }

  async function prepare(step: PageStep, letter: string): Promise<Prepared> {
    const found = locate(step);
    if ("ok" in found) return found;
    field = found.element && subjectOf(found.element);
    const facts = factsOf(found.element ?? doc.body);
    const { lines } = await takeView(doc, { letter, refs, reach: REACH });
    return { ok: true, facts, before: lines };
  }

  function perform(step: PageStep, guard: boolean, write: Write = "insert"): Performed {
    const listening = begin();
    if (listening.touched) return fail("user");
    const element = find(step);
    if (element && "ok" in element) return element;
    listening.guard = guard;
    listening.blocked = listening.submitted = false;
    listening.invalid = [];
    if (step.do === "scroll") return scroll(element, step.value ?? "down", doc);
    if (step.do === "wait") return { ok: true };
    if (!element) return fail("no-ref");
    if (step.do === "press") return press(element, step.value ?? "");
    if (step.do === "fill") return fill(element, step.value ?? "", write);
    if (step.do === "hover") {
      hover(element);
      return { ok: true };
    }
    const { link, newTab } = factsOf(element);
    return link && newTab ? { ok: true, open: link } : click(element);
  }

  /**
   * It says that its list is open, and there is nothing to see yet: the list is
   * not there, not in its place, or still at the start of growing from nothing.
   */
  function isOpening(element: Element) {
    if (element.getAttribute("aria-expanded") !== "true") return false;
    const id = element.getAttribute("aria-controls") ?? element.getAttribute("aria-owns");
    // Some name the list only once it is there.
    if (!id) return roleOf(element) === "combobox";
    const { body } = element.ownerDocument;
    let at: Element | null = element.ownerDocument.getElementById(id);
    for (; at && at !== body && !at.contains(element); at = at.parentElement) {
      const box = boxOf(at);
      const seen = isRendered(at, { visibilityProperty: true, opacityProperty: true });
      if (seen && box.width > 1 && box.height > 1 && !isAway(box)) return false;
    }
    return true;
  }

  /** Spinners never end and nobody waits for them; in a tab that is not drawn, nothing moves. */
  function isAnimated() {
    const ends = (a: Animation) => Number(a.effect?.getComputedTiming().endTime) < 2000;
    return !doc.hidden && doc.getAnimations().some((a) => a.playState === "running" && ends(a));
  }

  function pulse(): Pulse {
    const { mutations, blocked, submitted, touched, invalid } = begin();
    const safe = field && isAlive(field) ? safeValue(field) : null;
    const value = safe && "value" in safe ? cut(safe.value, 4100) : null;
    const moving = (field !== null && isOpening(field)) || isAnimated();
    return { mutations: mutations(), moving, blocked, submitted, touched, value, invalid };
  }

  function mark(ref: number | null) {
    marked?.cancel();
    const element = ref === null ? activeIn(doc) : refs.find(ref)?.element;
    if (!element?.isConnected) return;
    element.scrollIntoView({ block: "center", inline: "nearest" });
    // An animation is drawn by the browser and leaves the page's own markup and styles alone.
    marked = element.animate(
      [
        { outline: "3px solid #d9a441", outlineOffset: "2px" },
        { outline: "3px solid #8a6424", outlineOffset: "4px" },
      ],
      { duration: 900, direction: "alternate", iterations: MARK_MS / 900 },
    );
  }

  return async (command: ActorCommand): Promise<unknown> => {
    switch (command.type) {
      case "view": {
        const { letter, find: text, within, reach } = command;
        const entry = within === undefined ? undefined : refs.find(within);
        if (within !== undefined && (!entry || !isAlive(entry.element))) return fail("gone");
        return takeView(doc, { letter, refs, find: text, within: entry?.element, reach });
      }
      case "locate": {
        const found = locate(command.step);
        return "ok" in found ? found : ({ ok: true, at: found.at } satisfies Located);
      }
      case "prepare":
        return prepare(command.step, command.letter);
      case "perform":
        return perform(command.step, command.guard, command.write);
      case "pulse":
        return pulse();
      case "has":
        return (
          (await takeView(doc, { letter: "a", refs: createRefs(), find: command.text })).lines
            .length > 0
        );
      case "shown":
        return refs.commit();
      case "mark":
        end();
        return mark(command.ref);
      case "end":
        return end();
    }
  };
}

/** Watches the page while a tool is at work on it, and only then. */
function listen(doc: Document) {
  const stopped = new AbortController();
  let changes = 0;
  const observer = new MutationObserver((records) => {
    changes += records.length;
  });
  const state = {
    guard: true,
    blocked: false,
    submitted: false,
    touched: false,
    invalid: [] as string[],
    mutations() {
      changes += observer.takeRecords().length;
      return changes;
    },
    stop() {
      stopped.abort();
      observer.disconnect();
    },
  };
  const options = { capture: true, signal: stopped.signal };
  for (const each of documentsIn(doc)) {
    observer.observe(each, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const view = each.defaultView;
    for (const type of ["pointerdown", "keydown"])
      view?.addEventListener(
        type,
        (event) => {
          if (event.isTrusted) state.touched = true;
        },
        options,
      );
    view?.addEventListener(
      "submit",
      (event) => {
        if (state.guard && !state.touched) {
          event.preventDefault();
          event.stopImmediatePropagation();
          state.blocked = true;
        } else state.submitted = true;
      },
      options,
    );
    view?.addEventListener(
      "invalid",
      (event) => {
        const element = event.target as HTMLInputElement;
        const { validationMessage } = element;
        if (state.invalid.length < 10)
          state.invalid.push(`${JSON.stringify(cut(nameOf(element), 100))}: ${validationMessage}`);
      },
      options,
    );
  }
  return state;
}
