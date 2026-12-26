import { type Browser, browser } from "wxt/browser";
import * as z from "zod/mini";
import { withDeadline } from "../platform/page-access";
import { claim } from "../platform/page-actor";
import type { Command, Failure, StopReason, Update } from "./protocol";
import { sensitive, type Target, target } from "./target";
import { detailed, type Field, timeline } from "./timeline";

const commands = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("inspect"), windowId: z.int().check(z.positive()) }),
  z.strictObject({
    type: z.literal("start"),
    reload: z.boolean(),
    fields: z.array(z.enum(detailed)).check(z.maxLength(detailed.length)),
  }),
  z.strictObject({ type: z.literal("stop") }),
  z.strictObject({ type: z.literal("discard") }),
]);

/** Only install these listeners after confirmation, and never buffer unbound events. */
function observe(
  page: Target,
  fields: Field[],
  signal: AbortSignal,
  progress: (count: number, full: boolean) => void,
) {
  let run: ReturnType<typeof timeline> | undefined;
  const network = browser.webRequest;
  const filter: Browser.webRequest.RequestFilter = {
    tabId: page.tabId,
    urls: [page.pattern],
    types: ["xmlhttprequest"],
  };
  let tick: ReturnType<typeof setTimeout> | undefined;
  const start = (event: Browser.webRequest.OnBeforeRequestDetails): undefined => {
    if (!run || signal.aborted) return;
    const previous = run.count;
    run.start(event);
    if (run.count === previous) return;
    if (run.full) {
      progress(run.count, true);
      return;
    }
    // A burst of requests needs just one update to the panel counter.
    tick ??= setTimeout(() => {
      tick = undefined;
      if (run && !signal.aborted) progress(run.count, false);
    }, 100);
  };
  const sent = (event: Browser.webRequest.OnSendHeadersDetails) => run?.sent(event);
  const finish = (
    event:
      | Browser.webRequest.OnCompletedDetails
      | Browser.webRequest.OnBeforeRedirectDetails
      | Browser.webRequest.OnErrorOccurredDetails,
  ) => run?.finish(event);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(tick);
      run = undefined;
      network.onBeforeRequest.removeListener(start);
      network.onSendHeaders.removeListener(sent);
      network.onBeforeRedirect.removeListener(finish);
      network.onCompleted.removeListener(finish);
      network.onErrorOccurred.removeListener(finish);
    },
    { once: true },
  );
  network.onBeforeRequest.addListener(
    start,
    filter,
    fields.includes("body") ? ["requestBody"] : [],
  );
  if (fields.includes("requestHeaders"))
    network.onSendHeaders.addListener(sent, filter, ["requestHeaders"]);
  const extra: ["responseHeaders"] | [] =
    fields.includes("responseHeaders") || fields.includes("metrics") ? ["responseHeaders"] : [];
  network.onBeforeRedirect.addListener(finish, filter, extra);
  network.onCompleted.addListener(finish, filter, extra);
  network.onErrorOccurred.addListener(finish, filter);
  return (documentId: string) => {
    run = timeline({ tabId: page.tabId, origin: page.origin, documentId }, fields);
    return run;
  };
}

// Chromium 160 reports a successful optional grant but delivers no events until
// the next browser session. Keep only a boolean, never a tab or recording, here.
const pendingGrant = "recording:restart";
export function onRecordingGrant(change: Browser.permissions.Permissions) {
  if (change.permissions?.includes("webRequest")) {
    void browser.storage.session.set({ [pendingGrant]: true });
  }
}

export function serveRecording(port: Browser.runtime.Port) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let inspected = false;
  let offer: Target | undefined;
  let starting = false;
  let live: ReturnType<typeof timeline> | undefined;

  function post(update: Update) {
    try {
      port.postMessage(update);
    } catch {
      close();
    }
  }
  function close(update?: Update) {
    if (signal.aborted) return;
    lifetime.abort();
    port.onMessage.removeListener(receive);
    port.onDisconnect.removeListener(discard);
    if (update) post(update);
    port.disconnect();
  }
  const discard = () => close();
  const fail = (reason: Failure) => close({ type: "error", reason });
  function stop(reason: StopReason) {
    if (live) close({ type: "result", reason, rows: live.stop() });
    else fail(reason === "revoked" ? "permission" : "changed");
  }

  async function prepare(
    page: Target,
    command: Extract<Command, { type: "start" }>,
    deadline: AbortSignal,
  ) {
    const { tabId, windowId } = page;
    const { fields, reload } = command;
    if (
      fields.includes("schema") ||
      new Set(fields).size !== fields.length ||
      (reload && !page.reloadAllowed)
    )
      return fail("unavailable");
    if (!claim(tabId, signal)) return fail("busy");
    let loaded: (() => void) | undefined;
    const removed = (id: number) => {
      if (id === tabId) stop("changed");
    };
    const replaced = (_: number, id: number) => removed(id);
    const revoked = (change: Browser.permissions.Permissions) => {
      if (change.permissions?.includes("webRequest") || change.origins?.length) stop("revoked");
    };
    const updated = (id: number, change: Browser.tabs.OnUpdatedInfo) => {
      if (id !== tabId) return;
      if (
        change.discarded ||
        (change.url &&
          change.url !== page.url &&
          (!live || !change.url.startsWith(`${page.origin}/`) || sensitive(change.url)))
      )
        return stop("changed");
      if (loaded) {
        if (change.status === "complete") loaded();
      } else if (change.status === "loading") stop("changed");
    };
    const tabs = browser.tabs;
    signal.addEventListener(
      "abort",
      () => {
        tabs.onUpdated.removeListener(updated);
        tabs.onRemoved.removeListener(removed);
        tabs.onReplaced.removeListener(replaced);
        tabs.onDetached.removeListener(removed);
        browser.permissions.onRemoved.removeListener(revoked);
      },
      { once: true },
    );
    tabs.onUpdated.addListener(updated);
    tabs.onRemoved.addListener(removed);
    tabs.onReplaced.addListener(replaced);
    tabs.onDetached.addListener(removed);
    browser.permissions.onRemoved.addListener(revoked);

    const verify = async (afterReload: boolean) => {
      const [found, session] = await Promise.all([
        target(windowId, deadline, true),
        browser.storage.session.get(pendingGrant),
      ]);
      deadline.throwIfAborted();
      if (typeof found === "string") return fail(found);
      if (session[pendingGrant]) return fail("restart");
      if (
        found.tabId !== tabId ||
        found.url !== page.url ||
        (found.documentId === page.documentId) === afterReload
      )
        return fail("changed");
      return found.documentId;
    };
    let documentId = await verify(false);
    if (!documentId || deadline.aborted) return;
    const bind = observe(page, fields, signal, (count, full) => {
      if (full) stop("limit");
      else post({ type: "live", count });
    });
    if (reload) {
      const complete = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      await Promise.all([tabs.reload(tabId), complete]);
      loaded = undefined;
      deadline.throwIfAborted();
      documentId = await verify(true);
      if (!documentId || deadline.aborted) return;
    }
    live = bind(documentId);
    const timeout = setTimeout(() => stop("timeout"), 10 * 60_000);
    const keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        clearInterval(keepAlive);
      },
      { once: true },
    );
    post({ type: "live", count: 0 });
  }

  function receive(message: unknown) {
    if (signal.aborted) return;
    const command: Command | undefined = commands.safeParse(message).data;
    if (!command) return fail("unavailable");
    if (command.type === "discard") return discard();
    if (command.type === "stop") return stop("stopped");
    if (command.type === "inspect" && !inspected) {
      inspected = true;
      void withDeadline(
        (deadline) =>
          Promise.all([
            target(command.windowId, deadline),
            browser.permissions.contains({ permissions: ["webRequest"] }),
            browser.storage.session.get(pendingGrant),
          ]),
        signal,
      )
        .then(([page, granted, session]) => {
          if (signal.aborted) return;
          if (typeof page === "string") return fail(page);
          if (!granted) return post({ type: "grant", origin: page.origin });
          if (session[pendingGrant]) return fail("restart");
          offer = page;
          post({ type: "ready", origin: page.origin, reloadAllowed: page.reloadAllowed });
        })
        .catch(() => fail("unavailable"));
      return;
    }
    if (command.type !== "start" || !offer) return fail("unavailable");
    if (starting) return;
    starting = true;
    const page = offer;
    post({ type: "preparing" });
    void withDeadline((deadline) => prepare(page, command, deadline), signal).catch(() =>
      fail("interrupted"),
    );
  }
  port.onDisconnect.addListener(discard);
  port.onMessage.addListener(receive);
}
