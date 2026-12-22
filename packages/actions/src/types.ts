/** One step the model asked for. ref is only the number: the letter names the document. */
export type PageStep = {
  do: "click" | "fill" | "press" | "hover" | "scroll" | "wait";
  ref?: number;
  value?: string;
};

/** A line of the page and how many screens it is from what the reader sees; 0 is on screen. */
export type ViewLine = [text: string, far: number];

export type View = {
  url: string;
  title: string;
  lines: ViewLine[];
  /** Which screen of how many. */
  screen: [number, number];
  /** Controls that are there but not in lines. */
  above: number;
  below: number;
};

/** What an element is, read from the page. Its words are the page's own and may lie. */
export type Facts = {
  role: string;
  name: string;
  tag: string;
  /** Password, card number or one-time code. */
  secret: boolean;
  file: boolean;
  disabled: boolean;
  /** Text can be typed: "line" submits on Enter, "area" and "editor" take a line break. */
  text: "line" | "area" | "editor" | null;
  /** An ordinary link: it goes to another address and nothing else is declared on it. */
  link: string | null;
  newTab: boolean;
  /** A click submits its form. */
  submitter: boolean;
  /** aria-expanded, aria-haspopup or summary. */
  expands: boolean;
  /** An open list with a highlighted option: Enter picks it. */
  picking: boolean;
  form: FormFacts | null;
  /** The table row or list item it is in. */
  row: string;
  /** An amount of money near it, or "". */
  money: string;
  /** Whether the page asks for a card number. */
  card: boolean;
};

export type FormFacts = {
  method: string;
  /** Where it is sent. */
  action: string;
  search: boolean;
  /** Enter in one of its fields submits it. */
  enter: boolean;
  /** The button Enter would press. */
  button: string;
  /** What the reader can see filled in, secrets left out. */
  fields: [name: string, value: string][];
};

export type StepError =
  | "gone"
  | "changed"
  | "hidden"
  | "disabled"
  | "covered"
  /** Covered too, in a tab that is not drawn: what is closing there never gets to close. */
  | "asleep"
  | "read-only"
  | "not-fillable"
  | "no-option"
  | "bad-value"
  | "no-ref"
  | "bad-key"
  | "bad-scroll"
  | "user";

export type Failure = { ok: false; error: StepError; detail: string[] };
export type Located = { ok: true; at: [number, number] } | Failure;
export type Prepared = { ok: true; facts: Facts; before: ViewLine[] } | Failure;
export type Performed =
  | {
      ok: true;
      /** The field's value before, to tell whether anything was written. */
      was?: string;
      /** The background opens these: a page cannot without a real click. */
      open?: string;
      /** Scrolling had nowhere to go. */
      edge?: boolean;
    }
  | Failure;

/** What happened on the page since the last question. */
export type Pulse = {
  /** Grows with every change to the page. */
  mutations: number;
  /** Something is still sliding or fading into place. */
  moving: boolean;
  /** A form was about to be sent without approval, and was not. */
  blocked: boolean;
  submitted: boolean;
  /** The reader clicked or typed on the page. */
  touched: boolean;
  /** The current value of the step's field. */
  value: string | null;
  /** Fields the browser refused to send, with its reason. */
  invalid: string[];
};

/**
 * Editors keep their own idea of the selection and learn of a new one a moment
 * later, so an editor is selected first, and written to by the next command.
 */
export type Write = "select" | "insert" | "paste";

export type ActorCommand =
  | { type: "view"; letter: string; find?: string; within?: number; reach?: number }
  | { type: "locate"; step: PageStep }
  | { type: "prepare"; step: PageStep; letter: string }
  | { type: "perform"; step: PageStep; guard: boolean; write?: Write }
  | { type: "pulse" }
  | { type: "has"; text: string }
  /** What is on screen now is what the model was shown. */
  | { type: "shown" }
  | { type: "mark"; ref: number | null }
  | { type: "end" };
