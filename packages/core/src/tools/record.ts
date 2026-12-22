// What the model is told about an action. Our own words come first; whatever
// the page says stays inside the fence.
import { type Change, render } from "@sidesloth/actions/diff";
import { cutToTokens, estimateTokens } from "../budget";
import type { ActRecord, ActStep, PageProblem } from "../chat";
import { fence } from "../prompts";

const MAX_CHANGE_TOKENS = 2000;
export const LOOK = "Take a snapshot to see the page.";

export const PROBLEMS: Record<PageProblem, string> = {
  gone: "the element is no longer there",
  changed: "the element now reads differently, so nothing was done",
  hidden: "the element cannot be seen now",
  disabled: "the element is disabled",
  covered: "something is in front of it; deal with that first",
  asleep:
    "something is in front of it, and pages in the background cannot finish closing it; ask the user to switch to this tab",
  "read-only": "the field is read-only",
  "not-fillable":
    "it takes no text; click it and then click an option, or use the field it belongs to",
  "no-option": "there is no such option; use one of those listed",
  "bad-value": "the field does not accept this value; see the format next to it",
  "no-ref": "this step needs the ref of an element",
  "bad-key": "no such key; use one of those listed, and fill to enter text",
  "bad-scroll": "value must be up, down, top or bottom",
  user: "the user is using the page, so the tools let go of it",
  lost: "the page has gone to another address",
  "no-answer": "the page does not answer; it may be showing a dialog the user has to close",
  "not-seen": "the text did not appear within 10 seconds",
  "not-written": "the field still holds what it did before",
};

const STATUS: Record<ActStep["status"], string> = {
  done: "done",
  failed: "failed",
  unknown: `it is not known whether this was done. Do not do it again. ${LOOK}`,
  denied: "not done, the user declined it. Do not try it again or another way",
  user: `the user took care of this step. ${LOOK}`,
};

const stepLine = (step: ActStep, n: number) => {
  const { ref, status, note, submitted } = step;
  const sent = submitted ? ", the form was sent" : "";
  return `${n} ${step.do}${ref ? ` ${ref}` : ""}: ${STATUS[status]}${note ? `, ${note}` : ""}${sent}`;
};

function changed(record: ActRecord, limit: number) {
  const lines = render(record.changes as Change[]);
  let text = "";
  let left = Math.min(limit, MAX_CHANGE_TOKENS);
  for (const [i, line] of lines.entries()) {
    const next = `\n${fence(cutToTokens(line, 400))}`;
    left -= estimateTokens(next);
    if (left < 0) return `${text}\n(${lines.length - i} more changes, not shown)`;
    text += next;
  }
  return text;
}

/** The result of a call that is over, for whatever reason. room is in tokens. */
export function actOutput(record: ActRecord, room = MAX_CHANGE_TOKENS) {
  const { total, started } = record;
  const steps = started
    ? [...record.steps, { do: "step", status: "unknown" } satisfies ActStep]
    : record.steps;
  const bad = steps.flatMap(({ status }, i) => (status === "failed" ? [i + 1] : []));
  const lines = steps.map((step, i) => stepLine(step, i + 1));
  if (steps.length < total)
    lines.push(`${steps.length + 1}${total > steps.length + 1 ? ` to ${total}` : ""}: not run`);
  if (bad.length) lines.unshift(`Step ${bad.join(", ")} failed.`);
  const page = changed(record, room);
  if (page) lines.push(`<page>${page}\n</page>`);
  else if (steps.length && steps.every(({ status }) => status === "done"))
    lines.push("Nothing on the page changed near what is on screen.");
  return lines.join("\n");
}

/** Without the page's words: whether something was done must outlive what it looked like. */
export const withoutPage = (output: string) =>
  output.replace(/\n<page>[\s\S]*$/, "\n[page content cleared]");
