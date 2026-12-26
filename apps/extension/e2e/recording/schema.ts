// Test-only MAIN world experiment. Only inspect what the gallery itself parses.
// No clone, extra body read, object traversal or page-supplied names/values.
export function install(origin: string, key: string) {
  const slot = Symbol.for(key);
  if (location.href !== `${origin}/gallery` || Reflect.has(window, slot)) return false;
  const original = Response.prototype.json;
  const originalFetch = window.fetch;
  const observed = new WeakSet<Response>();
  let active = true;
  let matched: Record<string, string> | undefined;

  // A page can call its reader on a response from another frame or an earlier fetch.
  function track(this: unknown, ...args: Parameters<typeof fetch>) {
    const pending = Reflect.apply(originalFetch, this, args);
    if (!active || matched || (this != null && this !== window)) return pending;
    return pending.then((response) => {
      if (active && !matched) observed.add(response);
      return response;
    });
  }

  function read(this: Response) {
    const result = original.call(this);
    if (!active || matched || !observed.has(this) || !this.url) return result;
    const url = new URL(this.url);
    const size = Number(this.headers.get("content-length"));
    if (
      url.origin !== origin ||
      url.pathname !== "/api/list" ||
      this.redirected ||
      this.headers.get("content-type") !== "application/json" ||
      this.headers.has("content-encoding") ||
      !(size > 0 && size <= 512 * 1024)
    )
      return result;
    // This adds a promise reaction. It is not transparent enough to ship.
    return result.then((value) => {
      if (!active || matched || !value || typeof value !== "object") return value;
      const fields: Record<string, string> = {};
      for (const name of ["items", "total"]) {
        if (!Object.hasOwn(value, name)) continue;
        const item = value[name];
        fields[name] = item === null ? "null" : Array.isArray(item) ? "array" : typeof item;
      }
      if (Object.keys(fields).length) matched = fields;
      return value;
    });
  }

  function stop() {
    active = false;
    clearTimeout(timer);
    window.removeEventListener("pagehide", stop);
    if (window.fetch === track) window.fetch = originalFetch;
    if (Response.prototype.json === read) Response.prototype.json = original;
    if (Reflect.get(window, slot) === stop) Reflect.deleteProperty(window, slot);
    return matched;
  }
  const timer = setTimeout(stop, 30_000);
  window.addEventListener("pagehide", stop);
  Reflect.set(window, slot, stop);
  window.fetch = track;
  Response.prototype.json = read;
  return true;
}

export function uninstall(key: string): unknown {
  const stop = Reflect.get(window, Symbol.for(key));
  return typeof stop === "function" ? stop() : undefined;
}

// Page reports are untrusted even when executeScript targets a known document.
export function candidate(value: unknown) {
  if (!value || typeof value !== "object") return;
  const fields: Record<string, string> = {};
  for (const name of ["items", "total"]) {
    const type = Reflect.get(value, name);
    if (["array", "object", "string", "number", "boolean", "null"].includes(type))
      fields[name] = type;
  }
  if (Object.keys(fields).length) return { path: "/api/list", fields };
}
