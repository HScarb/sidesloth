// The only fetch the model gateway gets in the extension. Before every request
// it checks that the destination is one of the origins of the provider this
// request belongs to, and that the user granted that origin; otherwise nothing
// is sent. Redirects fail.
import { FetchBlockedError } from "@sidesloth/llm";
import { hasOrigin } from "./settings";

export function createGuardedFetch(
  origins: () => readonly string[] | Promise<readonly string[]>,
  send: typeof fetch = globalThis.fetch.bind(globalThis),
): typeof fetch {
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    const allowed = await origins();
    if (!allowed.includes(target.origin)) {
      throw new FetchBlockedError("the destination is not this provider's address");
    }
    if (!(await hasOrigin(target.origin))) {
      throw new FetchBlockedError("the provider's origin is not granted");
    }
    if (input instanceof Request) return send(new Request(input, { ...init, redirect: "error" }));
    return send(input, { ...init, redirect: "error" });
  };
}
