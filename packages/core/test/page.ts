// A page made of controls, standing in for the injected script. Whatever a
// step does to it is up to the test.
import type { Facts, PageStep, View } from "@sidesloth/actions";
import type { AgentPage, AgentTab, AgentTabs, Outcome, PageFailure } from "../src/index";

export type Control = Partial<Facts> & { name: string; value?: string };
export type FakeDoc = {
  id: string;
  url: string;
  title: string;
  controls: Record<number, Control>;
  text: string[];
};
type Effect = (doc: FakeDoc, step: PageStep) => Partial<Extract<Outcome, { ok: true }>>;

const facts = ({ value: _, ...over }: Control): Facts => ({
  role: "button",
  tag: "button",
  secret: false,
  file: false,
  disabled: false,
  text: null,
  link: null,
  newTab: false,
  submitter: false,
  expands: false,
  picking: false,
  form: null,
  row: "",
  money: "",
  card: false,
  ...over,
});

export function fakePages(docs: Record<number, FakeDoc>, effect: Effect = () => ({})) {
  /** Everything that was really done to a page. */
  const done: { step: PageStep; guard: boolean; doc: string }[] = [];
  const opened: string[] = [];
  const marks: (number | undefined)[] = [];
  const view = (doc: FakeDoc, letter: string, keep = ""): View => ({
    url: doc.url,
    title: doc.title,
    screen: [1, 1],
    above: 0,
    below: 0,
    lines: [
      ...doc.text,
      ...Object.entries(doc.controls).map(
        ([n, { role = "button", name, value }]) =>
          `[${letter}${n}] ${role} ${JSON.stringify(name)}${value === undefined ? "" : ` = ${JSON.stringify(value)}`}`,
      ),
    ]
      .filter((line) => line.includes(keep))
      .map((line) => [line, 0]),
  });
  function attach(tabId: number, doc: FakeDoc): AgentPage {
    const gone = () => docs[tabId]?.id !== doc.id;
    const lost: PageFailure = { ok: false, error: "lost", detail: [] };
    return {
      tabId,
      documentId: doc.id,
      url: doc.url,
      title: doc.title,
      view: async ({ letter, find }) => (gone() ? lost : view(doc, letter, find)),
      after: async (letter) => (gone() ? lost : view(doc, letter)),
      async prepare(step, letter) {
        if (gone()) return lost;
        const control = step.ref === undefined ? { name: "", tag: "body" } : doc.controls[step.ref];
        if (!control) return { ok: false, error: "gone", detail: [] };
        return { ok: true, facts: facts(control), before: view(doc, letter).lines };
      },
      async perform(step, { guard }) {
        done.push({ step, guard, doc: doc.id });
        const field = step.ref === undefined ? undefined : doc.controls[step.ref];
        const was = step.do === "fill" ? field?.value : undefined;
        if (field && was !== undefined) field.value = step.value;
        const outcome = effect(doc, step);
        const pulse = {
          mutations: 1,
          moving: false,
          blocked: false,
          submitted: false,
          touched: false,
          invalid: [],
          value: field?.value ?? null,
        };
        return { ok: true, moved: gone(), pulse, was, ...outcome };
      },
      shown: async () => {},
      release: async (mark) => void marks.push(mark),
    };
  }
  const tab = (tabId: number): AgentTab | undefined => {
    const doc = docs[tabId];
    return doc && { tabId, url: doc.url, title: doc.title, loaded: true, access: "granted" };
  };
  const tabs: Pick<AgentTabs, "list" | "inspect" | "attach" | "open"> = {
    list: async () => Object.keys(docs).flatMap((id) => tab(Number(id)) ?? []),
    inspect: async (tabId) => tab(tabId),
    async attach({ tabId }, documentId) {
      const doc = docs[tabId];
      if (!doc || (documentId && doc.id !== documentId)) return "This page is no longer open.";
      return attach(tabId, doc);
    },
    async open(target) {
      if ("back" in target) return tab(target.back) ?? "Gone.";
      opened.push(target.url);
      const tabId = target.tabId ?? 40 + opened.length;
      docs[tabId] = {
        id: `open-${opened.length}`,
        url: target.url,
        title: "Opened",
        controls: {},
        text: ["Hello"],
      };
      return tab(tabId) ?? "Gone.";
    },
  };
  return { tabs, done, opened, marks };
}
