import { type Browser, browser } from "wxt/browser";
import { withDeadline } from "../platform/page-access";
import { claim } from "../platform/page-actor";
import { type Failure, recordingFields, type StopReason } from "./protocol";
import { sensitive, type Target, target } from "./target";
import { type Field, type Row, timeline } from "./timeline";

type Timeline = ReturnType<typeof timeline>;
export type Capture = ReturnType<typeof createCapture>;

/** A segment's callbacks never see the next binding, even if already queued at pause. */
function observe(
  page: Target,
  fields: Field[],
  signal: AbortSignal,
  limit: () => void,
  progress?: () => void,
) {
  let run: Timeline | undefined;
  const network = browser.webRequest;
  const filter: Browser.webRequest.RequestFilter = {
    tabId: page.tabId,
    urls: [page.pattern],
    types: ["xmlhttprequest"],
  };
  let tick: ReturnType<typeof setTimeout> | undefined;
  const start = (event: Browser.webRequest.OnBeforeRequestDetails): undefined => {
    if (!run) return;
    const previous = run.count;
    run.start(event);
    if (run.full) return void limit();
    if (!progress || run.count === previous) return;
    tick ??= setTimeout(() => {
      tick = undefined;
      if (run) progress();
    }, 100);
  };
  const sent = (event: Browser.webRequest.OnSendHeadersDetails) => {
    run?.sent(event);
    if (run?.full) limit();
  };
  const finish = (
    event:
      | Browser.webRequest.OnCompletedDetails
      | Browser.webRequest.OnBeforeRedirectDetails
      | Browser.webRequest.OnErrorOccurredDetails,
  ) => {
    run?.finish(event);
    if (run?.full) limit();
  };
  signal.addEventListener("abort", () => {
    clearTimeout(tick);
    run = undefined;
    network.onBeforeRequest.removeListener(start);
    network.onSendHeaders.removeListener(sent);
    network.onBeforeRedirect.removeListener(finish);
    network.onCompleted.removeListener(finish);
    network.onErrorOccurred.removeListener(finish);
  });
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
  return (binding: Timeline) => {
    run = binding;
  };
}

/** The caller owns the claim signal and aborts it when the run finishes or waits. */
export function createCapture(
  page: Target,
  initialFields: Field[],
  reload: boolean,
  onEnd: (reason: StopReason) => void,
  progress?: () => void,
  onNavigation = progress,
) {
  const { tabId, windowId, origin } = page;
  const lifetime = new AbortController();
  let fields = [...initialFields];
  let active: AbortController | undefined;
  let live: Timeline | undefined;
  let binding: AbortController | undefined;
  let navigation: Promise<void> | undefined;
  let loaded: (() => void) | undefined;
  let failure: Failure = "interrupted";
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function pause() {
    binding?.abort();
    binding = undefined;
    navigation = undefined;
    loaded = undefined;
    active?.abort();
    active = undefined;
    if (!live) lifetime.abort(); // Never retry an interrupted initial reload.
  }
  function stop(): Row[] {
    pause();
    lifetime.abort();
    clearTimeout(timeout);
    return live?.stop() ?? [];
  }
  function end(reason: StopReason) {
    if (lifetime.signal.aborted) return;
    stop();
    onEnd(reason);
  }

  function activated(info: { windowId: number; tabId: number }) {
    if (!live && info.windowId === windowId && info.tabId !== tabId) end("changed");
  }

  // Each document owns its listeners and probe. Only the latest probe may publish a binding.
  function follow(run: Timeline, loading: boolean) {
    binding?.abort();
    binding = new AbortController();
    const { signal } = binding;
    const arrived = loading ? Promise.withResolvers<void>() : undefined;
    loaded = arrived?.resolve;
    navigation = withDeadline(async (deadline) => {
      if (arrived) await arrived.promise;
      deadline.throwIfAborted();
      return target(windowId, deadline, page, "navigate");
    }, signal)
      .then((found) => {
        if (signal.aborted) return;
        if (found === "sensitive") return end(found);
        if (typeof found === "string") return end(found === "permission" ? "revoked" : "changed");
        const bind = observe(found, fields, signal, () => end("limit"), progress);
        page = found;
        run.resume(fields, page);
        bind(run);
        navigation = undefined;
        onNavigation?.();
      })
      .catch(() => {
        if (!signal.aborted) end("interrupted");
      });
    onNavigation?.();
  }

  // Unlike network listeners, these guards stay installed while waiting for approval.
  function watch() {
    const removed = (id: number) => {
      if (id === tabId) end("changed");
    };
    const replaced = (_: number, id: number) => removed(id);
    const revoked = (change: Browser.permissions.Permissions) => {
      if (change.permissions?.includes("webRequest") || change.origins?.length) end("revoked");
    };
    const updated = (id: number, change: Browser.tabs.OnUpdatedInfo, tab: Browser.tabs.Tab) => {
      if (id !== tabId) return;
      if (change.discarded) return end("changed");
      if (change.url && sensitive(change.url)) return end("sensitive");
      if (!live || !binding) {
        // Before consent is consumed or while paused, no navigation is authorized.
        if (change.url && change.url !== page.url) return end("changed");
        if (change.status === "loading" && !loaded) return end("changed");
      } else if (!loaded && (change.status === "loading" || change.url)) {
        follow(live, (change.status ?? tab.status) === "loading");
        return;
      }
      if (loaded && (change.status === "complete" || (change.url && tab.status === "complete"))) {
        loaded();
        loaded = undefined;
      }
    };
    const tabs = browser.tabs;
    lifetime.signal.addEventListener("abort", () => {
      tabs.onUpdated.removeListener(updated);
      tabs.onRemoved.removeListener(removed);
      tabs.onReplaced.removeListener(replaced);
      tabs.onDetached.removeListener(removed);
      browser.permissions.onRemoved.removeListener(revoked);
    });
    tabs.onUpdated.addListener(updated);
    tabs.onRemoved.addListener(removed);
    tabs.onReplaced.addListener(replaced);
    tabs.onDetached.addListener(removed);
    browser.permissions.onRemoved.addListener(revoked);
  }

  async function prepare(deadline: AbortSignal, signal: AbortSignal): Promise<Failure | undefined> {
    let found = await target(windowId, deadline, page, live ? "resume" : "start");
    deadline.throwIfAborted();
    if (typeof found === "string") return found;
    if (found.documentId !== page.documentId || (!live && found.url !== page.url)) return "changed";
    binding = new AbortController();
    const bind = observe(found, fields, binding.signal, () => end("limit"), progress);
    if (!live && reload) {
      const complete = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      await Promise.all([browser.tabs.reload(tabId), complete]);
      loaded = undefined;
      deadline.throwIfAborted();
      found = await target(windowId, deadline, page, "start");
      deadline.throwIfAborted();
      if (typeof found === "string") return found;
      if (found.url !== page.url || found.documentId === page.documentId) return "changed";
    }
    page = found;
    if (live) live.resume(fields);
    else {
      live = timeline(page, fields, progress ? undefined : 1);
      timeout = setTimeout(() => end("timeout"), 10 * 60_000);
    }
    bind(live);
    // An Agent already has the runtime's keepalive. Only a manual session needs its own.
    if (progress) {
      const keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
      signal.addEventListener("abort", () => clearInterval(keepAlive));
    }
  }

  function fail(reason: Failure) {
    failure = reason;
    if (live)
      end(reason === "permission" ? "revoked" : reason === "changed" ? "changed" : "interrupted");
    else stop();
    return false;
  }

  return {
    async start(owner: AbortSignal): Promise<boolean> {
      if (lifetime.signal.aborted || active || owner.aborted) return false;
      if (!recordingFields.safeParse(fields).success || (!live && reload && !page.reloadAllowed))
        return fail("unavailable");
      if (!claim(tabId, owner)) return fail("busy");
      active = new AbortController();
      const { signal } = active;
      owner.addEventListener("abort", pause);
      signal.addEventListener("abort", () => owner.removeEventListener("abort", pause));
      const initial = !live;
      try {
        if (initial) {
          watch();
          browser.tabs.onActivated.addListener(activated);
        }
        const error = await withDeadline((deadline) => prepare(deadline, signal), signal);
        if (signal.aborted) return false;
        return error ? fail(error) : true;
      } catch {
        return signal.aborted ? false : fail("interrupted");
      } finally {
        if (initial) browser.tabs.onActivated.removeListener(activated);
      }
    },
    origin,
    get switching() {
      return navigation !== undefined;
    },
    async ready(): Promise<boolean> {
      while (navigation !== undefined) await navigation;
      return !!binding && !!live;
    },
    pause,
    stop,
    upgrade(next: Field[]): boolean {
      if (
        active ||
        !live ||
        lifetime.signal.aborted ||
        !recordingFields.safeParse(next).success ||
        next.length <= fields.length ||
        !fields.every((field) => next.includes(field))
      )
        return false;
      fields = [...next];
      return true;
    },
    step(n: number | undefined) {
      if (active) live?.step(n);
    },
    get failure() {
      return failure;
    },
    get rows(): readonly Row[] {
      return live?.rows ?? [];
    },
    get fields() {
      return [...fields];
    },
    get page() {
      return page;
    },
  };
}
