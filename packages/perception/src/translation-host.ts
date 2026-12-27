// Separate injected bundles share the isolated world's registry. Never trust a
// page-provided attribute (or a clone) as proof that the extension owns a node.
function hosts(): WeakSet<Element> | undefined {
  return Reflect.get(globalThis, Symbol.for("sidesloth.translation.hosts"));
}

export function markTranslationHost(element: Element): void {
  let set = hosts();
  if (!set) {
    set = new WeakSet();
    Reflect.set(globalThis, Symbol.for("sidesloth.translation.hosts"), set);
  }
  set.add(element);
}

export function isTranslationHost(element: Element): boolean {
  return hosts()?.has(element) ?? false;
}

export function translationCount(root: Element): number {
  const set = hosts();
  if (!set) return 0;
  let count = 0;
  for (const node of root.querySelectorAll("[data-sidesloth-translation]")) {
    if (set.has(node)) count++;
  }
  return count;
}
