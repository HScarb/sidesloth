// Performance gates, copied from docs/code-standards.md#性能门槛 and the M0
// plan §6.3. They may only be tightened; loosening needs the owner's consent
// recorded in the plan.
export const GATES = {
  /** Side panel cold start to input ready, P95. */
  coldStartMs: 300,
  /**
   * Input to next paint (Event Timing duration, in steps of 8 ms), P95 per
   * interaction. The self-test stalls each input by 70 ms, so it stays below that.
   */
  inputToPaintMs: 64,
  /** Long tasks (>50ms) in the side panel during start and typing. */
  panelLongTasks: 5,
  /** highlight.js injection, P95. */
  highlightInjectMs: 50,
  /** translate.js registration only, P95 strictly below this value. */
  translateInjectMs: 50,
  /** Page long tasks during highlighting or translation (reading itself is reported only). */
  pageLongTasksOutsideRead: 0,
  /** actor.js injection on a page of 13,000 elements, P95. */
  actorInjectMs: 50,
  /** Long tasks on that page while it is looked at and a field is filled in. */
  actorLongTasks: 0,
  /** Long tasks on a video page from its load until the summary box shows a saved summary. */
  videoLongTasks: 0,
  /** Long tasks in the side panel while a 4000 × 3000 photo is added. */
  photoLongTasks: 0,
  /** Inject + parse + chunk of the 10,000-character Chinese fixture, P95 (decision rule 3). */
  readMs: 150,
} as const;

export const RUNS = 30;
export const WARMUP = 3;
/** Characters typed per input-latency scenario. */
export const TYPED = 50;
