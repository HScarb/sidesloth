// snapshot, act and open_page. The background decides every step from what the
// page reports; the page is only ever told to do one thing at a time.
import type { Facts, PageStep, View } from "@sidesloth/actions";
import { type Change, changesBetween, merge, NEAR } from "@sidesloth/actions/diff";
import { parseUrl } from "@sidesloth/actions/url";
import type {
  ActRecord,
  ActStep,
  AgentPage,
  AgentTab,
  AgentTabs,
  ChatDataParts,
  DocRef,
  Outcome,
  PageAction,
  PageContext,
  PageFailure,
  PageRef,
} from "../chat";
import { classify, type Verdict } from "./classify";
import { actOutput, LOOK, PROBLEMS } from "./record";
import type { ActInput, OpenInput, SnapshotInput } from "./table";
import { renderView } from "./view";

export type Approval = ChatDataParts["approval"];
/** ask: nothing more is done until the reader has answered. */
export type Settled = { output: string } | { ask: Approval } | { denied: true };
/** What the reader answered to the approval; self means they did it by hand. */
export type Choice = { approval: Approval; answer: "allow" | "self" | "deny" };

type Deps = {
  tabs: AgentTabs;
  signal: AbortSignal;
  refs: readonly PageRef[];
  /** Addresses the reader typed in this conversation. */
  typed: ReadonlySet<string>;
  context: PageContext;
  records: Map<string, ActRecord>;
  /** Origins whose content is in this conversation. */
  readSites(): Iterable<string>;
  /** The tab shows this page now; what was read there before is out of date. */
  seen(tab: AgentTab): void;
  /** Tokens a result may take. */
  room(): number;
  /** Stores the conversation with everything above in it. */
  save(): Promise<void>;
};

const MAX_CHANGES = 300;
const originOf = (url: string) => parseUrl(url)?.origin ?? "";
const letters = "abcdefghijklmnopqrstuvwxyz";
const letterAt = (n: number) =>
  n < 26 ? (letters[n] ?? "") : (letters[Math.floor(n / 26) - 1] ?? "") + (letters[n % 26] ?? "");

function parse(ref: string) {
  const [, letter = "", number = ""] = /^([a-z]+)(\d+)$/.exec(ref) ?? [];
  return { letter, ref: Number(number) };
}
const plain = (text: string) => text.replace(/\s+/g, " ").trim();

/** Everything the reader sees before agreeing, and what must still be so afterwards. */
function actionOf(step: PageStep, facts: Facts, verdict: Verdict): PageAction {
  const { role, name, row, form, link } = facts;
  return {
    do: step.do,
    kind: verdict.do === "ask" ? verdict.kind : null,
    mine: verdict.do === "user" ? verdict.why : null,
    role,
    name,
    row,
    to: link ?? form?.action ?? "",
    fields: link ? [] : (form?.fields ?? []),
    text: step.do === "fill" && !facts.secret ? (step.value ?? "") : "",
  };
}
const same = (a: PageAction, b: PageAction) =>
  JSON.stringify({ ...a, kind: null }) === JSON.stringify({ ...b, kind: null });

export function pageTools(deps: Deps) {
  const { tabs, signal, refs, context, records } = deps;
  /** The document looked at last in this answer. */
  let last: DocRef | undefined;

  function docFor(page: Pick<AgentPage, "tabId" | "documentId" | "url" | "title">): DocRef {
    const { tabId, documentId, url, title } = page;
    const known = context.docs.findIndex((doc) => doc.documentId === documentId);
    const letter = context.docs[known]?.letter ?? letterAt(context.docs.length);
    const doc = { tabId, documentId, url, title, letter };
    context.docs = known < 0 ? [...context.docs, doc] : context.docs.with(known, doc);
    last = doc;
    return doc;
  }
  /** After an action the same tab can show another address, with or without another document. */
  function moved(view: View, { tabId, documentId }: { tabId: number; documentId: string }) {
    const { url, title } = view;
    deps.seen({ tabId, url, title, loaded: true, access: "granted" });
    return docFor({ tabId, documentId, url, title });
  }

  function unconfirmed(url: string) {
    const agreed = new Set([...refs.map((ref) => originOf(ref.url)), ...context.sites]);
    return [...new Set([originOf(url), ...deps.readSites()])].filter((s) => s && !agreed.has(s));
  }

  async function put(record: ActRecord) {
    const changes = record.changes.slice(0, MAX_CHANGES);
    records.set(record.toolCallId, { ...record, changes });
    await deps.save();
    signal.throwIfAborted();
  }

  // --- snapshot ---

  async function snapshot(tab: AgentTab, input: SnapshotInput) {
    const page = await tabs.attach(tab);
    if (typeof page === "string") return page;
    const doc = docFor(page);
    const target = input.ref ? parse(input.ref) : undefined;
    if (target && target.letter !== doc.letter)
      return `${input.ref} was on a page this tab no longer shows. Take a snapshot without ref.`;
    const view = await page.view({ letter: doc.letter, find: input.find, within: target?.ref });
    if ("ok" in view) return `Failed: ${PROBLEMS[view.error]}. Take a snapshot without ref.`;
    if (input.find && !view.lines.length) return "Nothing on the page contains that text.";
    await page.shown();
    return renderView(view, page.tabId, deps.room());
  }

  /** The tab a snapshot is of when the model does not say. */
  function defaultTab({ tabId, ref }: SnapshotInput): number | undefined {
    const from = ref && context.docs.find(({ letter }) => letter === parse(ref).letter);
    const doc = from || last;
    return tabId ?? doc?.tabId ?? refs[0]?.tabId ?? context.docs.at(-1)?.tabId;
  }

  // --- act ---

  /** What is there instead of the element the step wanted. */
  async function instead(page: AgentPage, doc: DocRef, failure: PageFailure): Promise<Change[]> {
    const { error, detail } = failure;
    const lines = detail.map((text): Change => `= ${text}`);
    if (!["gone", "changed", "covered", "asleep", "hidden"].includes(error)) return lines;
    const view = await page.view({ letter: doc.letter });
    if ("ok" in view) return lines;
    const name = /"(.+)"$/.exec(detail[0] ?? "")?.[1];
    const near = view.lines.flatMap(([text, far]) => (far <= NEAR ? [text] : []));
    const alike = name ? near.filter((text) => text.includes(name)) : [];
    return [...lines, ...new Set([...alike, ...near])].map(
      (text): Change => (text.startsWith("= ") ? (text as Change) : `= ${text}`),
    );
  }

  type Done = { record: ActRecord; stop: boolean };
  /** What is being worked on: the page, its letter, and how far the call has come. */
  type At = { page: AgentPage; doc: DocRef; record: ActRecord };

  /** Writes down what came of a step that was carried out. */
  async function finishStep(
    { page, doc, record }: At,
    step: ActStep,
    outcome: Extract<Outcome, { ok: true }>,
    before: View["lines"],
  ): Promise<Done> {
    const n = record.steps.length + 1;
    const { pulse } = outcome;
    const add = (step: ActStep, changes: string[], stop: boolean): Done => ({
      record: { ...record, started: false, steps: [...record.steps, step], changes },
      stop,
    });
    const notes = (pulse?.invalid ?? []).map((text) => `${n}: ${text}`);
    if (outcome.open) {
      const opened = await tabs.open({ url: outcome.open });
      if (typeof opened === "string")
        return add({ ...step, status: "failed", note: opened }, record.changes, true);
      remember(opened);
      const line = `${n}: tab ${opened.tabId} ${opened.title} ${opened.url}`;
      return add(
        { ...step, note: `opened in new tab ${opened.tabId}` },
        [...record.changes, line],
        false,
      );
    }
    if (outcome.moved) return arrive(page, step, add, n);
    const after = await page.after(doc.letter);
    if ("ok" in after) return add(step, [...record.changes, ...notes], true);
    if (after.url !== doc.url) moved(after, doc);
    const changes = merge(record.changes as Change[], changesBetween(before, after.lines));
    const touched = pulse?.touched ?? false;
    return add(
      touched ? { ...step, note: PROBLEMS.user } : step,
      [...notes, ...changes],
      touched || step.status !== "done",
    );
  }

  /** The step led to another document: the refs the model holds are of the old one. */
  async function arrive(
    from: AgentPage,
    step: ActStep,
    add: (step: ActStep, changes: string[], stop: boolean) => Done,
    n: number,
  ): Promise<Done> {
    const next = await tabs.attach(from);
    if (typeof next === "string")
      return add({ ...step, note: `the page went to another address. ${next}` }, [], true);
    try {
      const doc = docFor(next);
      const view = await next.after(doc.letter);
      if ("ok" in view)
        return add({ ...step, note: `the page went to another address. ${LOOK}` }, [], true);
      moved(view, next);
      await next.shown();
      const lines = view.lines.flatMap(([text, far]) => (far <= NEAR ? [`+ ${text}`] : []));
      return add(
        { ...step, note: "the page went to another address, and this is what is there" },
        [`${n}: ${view.title} ${view.url}`, ...lines],
        true,
      );
    } finally {
      await next.release();
    }
  }

  function remember(tab: AgentTab) {
    context.opened = [...new Set([...context.opened, tab.tabId])];
    deps.seen(tab);
  }

  type Asked = { ask: PageAction };
  /** One step, from looking at its element to writing down what came of it. */
  async function run(
    at: At,
    given: ActInput["steps"][number],
    agreed?: PageAction,
  ): Promise<Done | Asked> {
    const { page, doc, record } = at;
    const { value } = given;
    const step: PageStep = {
      do: given.do,
      ...(given.ref && { ref: parse(given.ref).ref }),
      ...(value !== undefined && { value }),
    };
    const base = { do: given.do, ref: given.ref, value };
    const fail = async (failure: PageFailure): Promise<Done> => {
      const note = PROBLEMS[failure.error];
      const status = failure.error === "no-answer" ? "unknown" : "failed";
      const failed = { ...base, value: undefined, status, note } satisfies ActStep;
      const changes = [...record.changes, ...(await instead(page, doc, failure))];
      return {
        record: { ...record, started: false, steps: [...record.steps, failed], changes },
        stop: true,
      };
    };
    const prepared = await page.prepare(step, doc.letter);
    signal.throwIfAborted();
    if (!prepared.ok) return fail(prepared);
    const { facts, before } = prepared;
    const verdict = classify(step, facts, doc.url);
    const action = actionOf(step, facts, verdict);
    if (agreed && !same(agreed, action)) return fail({ ok: false, error: "changed", detail: [] });
    if (!agreed && verdict.do !== "act") return { ask: action };
    if (verdict.do === "user") return { ask: action };
    await put({ ...record, started: true });
    const search = verdict.do === "act" && verdict.search;
    const outcome = await page.perform(step, { guard: !agreed && !search });
    signal.throwIfAborted();
    if (!outcome.ok) return fail(outcome);
    if (outcome.pulse?.blocked) return { ask: { ...action, kind: "submit" } };
    const { was, pulse, edge } = outcome;
    if (was !== undefined && pulse?.value === was && plain(value ?? "") !== plain(was))
      return fail({ ok: false, error: "not-written", detail: [] });
    const reads = pulse?.value ?? null;
    const note = edge
      ? "it was already at the end"
      : was !== undefined && reads !== null && plain(reads) !== plain(value ?? "")
        ? "but it now holds something else than the value given"
        : action.kind === "submit" && !pulse?.submitted && !outcome.moved
          ? "but no form was sent"
          : undefined;
    const { role, name } = facts;
    const done = {
      ...base,
      ...(given.ref && { role, name }),
      ...(facts.secret && { value: undefined }),
      status: "done",
      ...(note && { note }),
      ...(pulse?.submitted && { submitted: true }),
      ...(agreed && { confirmed: true }),
    } satisfies ActStep;
    return finishStep(at, done, outcome, before);
  }

  function docOf(input: ActInput): DocRef | string {
    const used = [...new Set(input.steps.flatMap(({ ref }) => (ref ? [parse(ref).letter] : [])))];
    if (used.length > 1)
      return "All refs in one act must come from the same page. Use one act for each.";
    const doc = used[0]
      ? context.docs.find(({ letter }) => letter === used[0])
      : (last ?? context.docs.at(-1));
    return doc ?? `No such page. ${LOOK}`;
  }

  /** The reader refused the step, or did it by hand: either way the rest is up to the model. */
  function closed(
    record: ActRecord,
    { approval, answer }: Choice,
    step?: ActInput["steps"][number],
  ) {
    const action = approval.reason === "write" ? approval.action : undefined;
    const last: ActStep = {
      do: step?.do ?? "open",
      ref: step?.ref,
      role: action?.role,
      name: action?.name,
      status: answer === "self" ? "user" : "denied",
      ...(approval.reason === "site" && {
        note: "using this site together with what was read elsewhere",
      }),
    };
    return { ...record, started: false, steps: [...record.steps, last] };
  }

  async function act(id: string, input: ActInput, choice?: Choice): Promise<Settled> {
    const { steps } = input;
    let record: ActRecord = records.get(id) ?? {
      toolCallId: id,
      total: steps.length,
      started: false,
      steps: [],
      changes: [],
    };
    const over = () => ({ output: actOutput(record, deps.room()) });
    // It was begun and never came back: whatever it did, it is not done twice.
    if (record.started) return over();
    if (choice && choice.answer !== "allow") {
      record = closed(record, choice, steps[record.steps.length]);
      await put(record);
      return over();
    }
    const doc = docOf(input);
    if (typeof doc === "string") return { output: doc };
    const { tabId, url, title } = doc;
    const ask = async (
      reason: { reason: "site"; sites: string[] } | { reason: "write"; action: PageAction },
    ) => {
      await put({ ...record, started: false });
      return { ask: { tabId, url, title, toolCallId: id, ...reason } };
    };
    if (choice?.approval.reason === "site")
      context.sites = [...new Set([...context.sites, ...choice.approval.sites])];
    const sites = unconfirmed(url);
    if (sites.length) return ask({ reason: "site", sites });
    const page = await tabs.attach(doc, doc.documentId);
    if (typeof page === "string") return { output: `Nothing was done. ${page} ${LOOK}` };
    let agreed = choice?.approval.reason === "write" ? choice.approval.action : undefined;
    let mark: number | undefined;
    try {
      while (record.steps.length < steps.length) {
        const step = steps[record.steps.length];
        if (!step) break;
        // A page can change its address without loading another document.
        const now = context.docs.find(({ letter }) => letter === doc.letter) ?? doc;
        const result = await run({ page, doc: now, record }, step, agreed);
        agreed = undefined;
        if ("ask" in result) {
          mark = step.ref ? parse(step.ref).ref : undefined;
          return await ask({ reason: "write", action: result.ask });
        }
        record = result.record;
        await put(record);
        if (result.stop) break;
      }
      await page.shown();
      return over();
    } finally {
      await page.release(mark);
    }
  }

  // --- open_page ---

  /** A link is taken from the page itself, so the model cannot put anything into the address. */
  async function linkAt(
    ref: string,
  ): Promise<{ url: string; action: PageAction | null; doc: DocRef } | string> {
    const { letter, ref: number } = parse(ref);
    const doc = context.docs.find((d) => d.letter === letter);
    if (!doc) return `No such page. ${LOOK}`;
    const page = await tabs.attach(doc, doc.documentId);
    if (typeof page === "string") return `${page} ${LOOK}`;
    try {
      const prepared = await page.prepare({ do: "scroll", ref: number }, letter);
      if (!prepared.ok) return `Failed: ${PROBLEMS[prepared.error]}. ${LOOK}`;
      const { link } = prepared.facts;
      if (!link) return `${ref} is not a link to a page. Use act to click it.`;
      const step: PageStep = { do: "click", ref: number };
      const verdict = classify(step, prepared.facts, doc.url);
      return {
        url: link,
        doc,
        action: verdict.do === "act" ? null : actionOf(step, prepared.facts, verdict),
      };
    } finally {
      await page.release();
    }
  }

  const pageRef = (url: string): PageRef => ({ tabId: 0, url, title: "" });

  async function open(id: string, input: OpenInput, choice?: Choice): Promise<Settled> {
    const record: ActRecord = records.get(id) ?? {
      toolCallId: id,
      total: 1,
      started: false,
      steps: [],
      changes: [],
    };
    if (record.started) return { output: actOutput(record) };
    if (choice?.answer === "deny") return { denied: true };
    if (choice?.answer === "self") {
      const over = closed(record, choice);
      await put(over);
      return { output: actOutput(over) };
    }
    const { to, tabId } = input;
    if (tabId !== undefined && !context.opened.includes(tabId))
      return { output: "tabId must be a tab you opened. Leave it out to open a new tab." };
    if (to === "back") return back(tabId ?? context.opened.at(-1), record);
    let url: string;
    const agreed = choice?.approval.reason === "write" ? choice.approval.action : undefined;
    if (/^[a-z]{1,2}\d{1,5}$/.test(to)) {
      const found = await linkAt(to);
      if (typeof found === "string") return { output: found };
      const { action, doc } = found;
      if (agreed && (!action || !same(agreed, action)))
        return { output: `Not opened: ${PROBLEMS.changed}. ${LOOK}` };
      if (action && !agreed)
        return {
          ask: {
            tabId: doc.tabId,
            url: doc.url,
            title: doc.title,
            toolCallId: id,
            reason: "write",
            action,
          },
        };
      url = found.url;
    } else {
      const address = /^[a-z][a-z\d+.-]*:/i.test(to) ? to : `https://${to}`;
      const parsed = parseUrl(address);
      if (!parsed || !/^https?:$/.test(parsed.protocol))
        return { output: "to must be the ref of a link, an http or https address, or back." };
      url = parsed.href;
      if (!deps.typed.has(url) && !choice)
        return { ask: { ...pageRef(url), toolCallId: id, reason: "url", to: url } };
    }
    await put({ ...record, started: true });
    return arrived(await tabs.open({ url, tabId }), record, agreed);
  }

  async function back(tabId: number | undefined, record: ActRecord): Promise<Settled> {
    if (tabId === undefined) return { output: "You can only go back in a tab you opened." };
    await put({ ...record, started: true });
    return arrived(await tabs.open({ back: tabId }), record);
  }

  async function arrived(
    tab: AgentTab | string,
    record: ActRecord,
    agreed?: PageAction,
  ): Promise<Settled> {
    records.delete(record.toolCallId);
    if (typeof tab === "string") return { output: `Failed: ${tab}` };
    if (agreed) {
      const { role, name } = agreed;
      const step: ActStep = { do: "open", role, name, status: "done", confirmed: true };
      records.set(record.toolCallId, { ...record, steps: [step] });
    }
    remember(tab);
    const { tabId, title, url } = tab;
    return {
      output: `Tab ${tabId} is open.\n<page>\n${JSON.stringify({ tabId, title, url }).replaceAll("<", "\\u003c")}\n</page>`,
    };
  }

  return { snapshot, defaultTab, act, open };
}
