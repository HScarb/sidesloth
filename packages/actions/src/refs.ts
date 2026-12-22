// Numbers for elements. They only ever go up, so a number the model saw
// earlier in the conversation never comes to mean another element.

export type Seen = { role: string; name: string };
type Entry = { element: WeakRef<Element>; shown: Seen; latest: Seen };

export function createRefs() {
  const numbers = new WeakMap<Element, number>();
  const entries = new Map<number, Entry>();
  const pending = new Set<Entry>();
  let last = 0;
  return {
    /** The element's number, with what it reads now. */
    of(element: Element, latest: Seen) {
      const known = numbers.get(element);
      const entry = known === undefined ? undefined : entries.get(known);
      if (known !== undefined && entry) {
        entry.latest = latest;
        pending.add(entry);
        return known;
      }
      last++;
      numbers.set(element, last);
      entries.set(last, { element: new WeakRef(element), shown: latest, latest });
      return last;
    },
    find(ref: number) {
      const entry = entries.get(ref);
      const element = entry?.element.deref();
      return entry && element ? { element, shown: entry.shown } : undefined;
    },
    /** What an element was called when the model last saw it, also after it is gone. */
    shown: (ref: number) => entries.get(ref)?.shown,
    /** The model has now been shown the latest. */
    commit() {
      for (const entry of pending) entry.shown = entry.latest;
      pending.clear();
    },
  };
}
export type Refs = ReturnType<typeof createRefs>;
