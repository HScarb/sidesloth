import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import type { ChatMessage, MarkdownRef, TurnState } from "@sidesloth/core";
import { afterEach, expect, test, vi } from "vitest";
import { createChatStore } from "../platform/chat-store";
import { type ChatEvent, commandSchema } from "../platform/protocol";
import { recipient } from "../recording/share";
import { testTarget } from "../testing/models";
import * as handoff from "../video/handoff";
import { createRuntime, type Execution, type MarkdownJob, type MarkdownOutcome } from "./runtime";

const send = (id: string, question = "Hello") => ({
  type: "send" as const,
  id,
  message: {
    id: crypto.randomUUID(),
    role: "user",
    metadata: { mode: "qa", windowId: 4, createdAt: 10 },
    parts: [{ type: "text", text: question }],
  } satisfies ChatMessage,
});

function harness() {
  const store = createChatStore(crypto.randomUUID());
  const jobs: (Execution & { finish(turn: TurnState): void })[] = [];
  const markdown: (MarkdownJob & { finish(outcome: MarkdownOutcome): void })[] = [];
  const ping = vi.fn();
  const options = {
    store,
    ping,
    notify: vi.fn(),
    clearSelections: vi.fn(),
    summaryTitle: async (title: string) => title,
    target: async () => ({ status: "ok" as const, target: testTarget() }),
    execute: (job: Execution) => new Promise<TurnState>((finish) => jobs.push({ ...job, finish })),
    executeMarkdown: (job: MarkdownJob) =>
      new Promise<MarkdownOutcome>((finish) => markdown.push({ ...job, finish })),
  };
  const runtime = createRuntime(options);
  return { ...runtime, store, jobs, options, ping, markdown };
}

afterEach(() => vi.useRealTimers());

const ref: MarkdownRef = { id: "doc", kind: "extract", name: "A.md", chars: 6, sections: 1 };
const blobOf = (text: string) => new NodeBlob([text]) as unknown as Blob;
const extracted: MarkdownOutcome = { ok: true, ref, blob: blobOf("secret"), calls: [] };
function task(kind: MarkdownRef["kind"], id = "a", to = recipient(testTarget())) {
  const { message } = send(id, "Local task");
  const user: ChatMessage = {
    ...message,
    metadata: {
      ...message.metadata,
      kind,
      ...(kind !== "extract" && {
        markdown: { id: ref.id, recipient: to, ...(kind === "digest" && { sections: ["one"] }) },
      }),
    },
  };
  if (kind === "extract")
    user.parts.push({ type: "data-page", data: { tabId: 3, url: "https://a.test/", title: "A" } });
  return { type: "send" as const, id, message: user };
}

async function complete(h: ReturnType<typeof harness>, outcome: MarkdownOutcome = extracted) {
  const done = Promise.withResolvers<void>();
  await h.attach("a", (e) => {
    if (e.type === "end") done.resolve();
  });
  const job = h.markdown.at(-1);
  if (!job) throw Error("missing Markdown job");
  job.finish(outcome);
  await done.promise;
  return (await h.store.get("a"))?.messages.at(-1);
}

test("Markdown extraction bypasses settings and publishes only a committed reference", async () => {
  const h = harness();
  const target = vi.spyOn(h.options, "target").mockRejectedValue(Error("no settings"));
  expect(await h.command(task("extract"))).toMatchObject({ ok: true });
  expect(target).not.toHaveBeenCalled();
  expect(h.jobs).toHaveLength(0);
  expect(h.markdown[0]?.target).toBeUndefined();
  expect((await h.store.get("a"))?.title).toContain("A");
  const events: ChatEvent[] = [];
  await h.attach("a", (event) => events.push(event));
  expect(events[0]).toMatchObject({
    type: "snapshot",
    answer: { metadata: { markdownTask: "extract", model: "", turn: { status: "running" } } },
  });
  expect(await complete(h)).toMatchObject({
    metadata: { turn: { status: "done" }, model: "" },
    parts: [{ type: "data-markdown", data: ref }],
  });
  expect(events.map((e) => e.type)).toEqual(["snapshot", "patch", "end"]);
  expect(JSON.stringify(events)).not.toContain("secret");
  expect(await (await h.store.file(ref.id))?.text()).toBe("secret");
  await h.command({ type: "delete", id: "a" });
  expect(await h.store.file(ref.id)).toBeUndefined();
});

test("Markdown versions require the same chat, a fresh recipient and no recording; restart never resends", async () => {
  const h = harness();
  await h.command(task("extract"));
  await complete(h);
  const share = { id: "r", recipient: recipient(testTarget()), indices: [0] };
  const capture = { token: "t", recipient: share.recipient, fields: [], reload: false };
  for (const cmd of [
    task("supplement", "other"),
    task("digest", "a", "old"),
    { ...task("digest"), share },
    { ...task("supplement"), capture },
    { ...task("extract"), capture },
  ])
    expect(await h.command(cmd)).toMatchObject({ ok: false });
  expect(h.markdown).toHaveLength(1);
  expect(await h.command(task("supplement"))).toMatchObject({ ok: true });
  const next: MarkdownRef = { ...ref, id: "next", parentId: ref.id, kind: "supplement" };
  await complete(h, { ok: true, ref: next, blob: blobOf("expanded"), calls: [] });
  expect(await (await h.store.file(next.id))?.text()).toBe("expanded");
  expect(await h.command(task("digest"))).toMatchObject({ ok: true });
  const job = h.markdown[2];
  expect(job?.target).toEqual(testTarget());
  expect(await (await job?.file(ref.id))?.text()).toBe("secret");
  expect(await job?.file(next.id)).toBeUndefined();
  const chat = await h.store.get("a");
  expect(JSON.stringify(chat)).not.toContain("model.test");
  const restarted = createRuntime(h.options);
  await restarted.command({
    type: "resume",
    id: "a",
    answerId: chat?.messages.at(-1)?.id ?? "",
    windowId: 4,
  });
  expect((await h.store.get("a"))?.messages.at(-1)?.metadata).toMatchObject({
    turn: { status: "stopped" },
  });
  expect(h.markdown).toHaveLength(3);
  expect(h.jobs).toHaveLength(0);
  await h.command({ type: "clear" });
});

test("Markdown processing cannot use a stopped answer or an unrelated upload as its source", async () => {
  const h = harness();
  await h.command(task("extract"));
  const answer = await complete(h);
  const chat = await h.store.get("a");
  if (!chat || !answer || !("turn" in answer.metadata)) throw Error("missing extraction");
  await h.store.put({
    ...chat,
    messages: [
      task("extract").message,
      { ...answer, metadata: { ...answer.metadata, turn: { status: "stopped" } } },
    ],
  });
  expect(await h.command(task("digest"))).toMatchObject({ ok: false });
  await h.store.put(chat);
  await h.store.addFiles("a", [{ id: "upload", blob: blobOf("private") }]);
  const { message } = task("supplement");
  if (!("windowId" in message.metadata) || !message.metadata.markdown) throw Error("missing task");
  message.metadata.markdown.id = "upload";
  expect(await h.command({ type: "send", id: "a", message })).toMatchObject({ ok: false });
  expect(h.markdown).toHaveLength(1);
});

test("Markdown jobs and blobs stay out of ordinary executions, even via forged attachment ids", async () => {
  const h = harness();
  await h.command(task("extract"));
  await complete(h);
  await h.store.addFiles("a", [{ id: "copy", blob: blobOf("explicit") }]);
  await h.store.addFiles("b", [{ id: "other", blob: blobOf("private") }]);
  const request = send("a");
  const message: ChatMessage = request.message;
  for (const id of [ref.id, "copy", "other"]) {
    const link = id === "copy" ? { markdownId: ref.id } : {};
    message.parts.push({
      type: "data-file",
      data: { id, kind: "text", bytes: 10, mediaType: "text/plain", name: "A.md", ...link },
    });
  }
  expect(await h.command(request)).toMatchObject({ ok: false });
  expect(
    await h.command(commandSchema.parse({ ...request, markdownRecipient: "another" })),
  ).toMatchObject({ ok: false });
  expect(h.jobs).toHaveLength(0);
  await h.command(commandSchema.parse({ ...request, markdownRecipient: recipient(testTarget()) }));
  const execution = h.jobs[0];
  expect(execution?.messages).toHaveLength(2);
  expect(await execution?.file(ref.id)).toBeUndefined();
  expect(await execution?.file("other")).toBeUndefined();
  expect(await (await execution?.file("copy"))?.text()).toBe("explicit");
  await h.command({ type: "clear" });
});

test.each(["stop", "revoke"])(
  "late Markdown completion after %s cannot leave a file",
  async (action) => {
    const h = harness();
    await h.command(task("extract"));
    const job = h.markdown[0];
    if (action === "stop") {
      const answer = (await h.store.get("a"))?.messages.at(-1);
      if (!answer || !("runId" in answer.metadata)) throw Error("missing run");
      await h.command({ type: "stop", id: "a", answerId: answer.id, runId: answer.metadata.runId });
    } else {
      job?.onRead("https://a.test");
      h.revoke("https://a.test");
    }
    expect(job?.signal.aborted).toBe(true);
    job?.finish(extracted);
    await h.command(send("a"));
    expect((await h.store.get("a"))?.messages[1]).toMatchObject({
      parts: [],
      metadata: { turn: { status: "stopped" } },
    });
    expect(await h.store.file(ref.id)).toBeUndefined();
    await h.command({ type: "clear" });
  },
);

test("Markdown commit conflicts leave the old file and never announce success", async () => {
  const h = harness();
  await h.store.addFiles("b", [{ id: ref.id, blob: blobOf("before") }]);
  await h.command(task("extract"));
  const events: ChatEvent[] = [];
  await h.attach("a", (event) => events.push(event));
  expect(await complete(h)).toMatchObject({ parts: [], metadata: { turn: { status: "failed" } } });
  expect(JSON.stringify(events)).not.toContain("data-markdown");
  expect(await (await h.store.file(ref.id))?.text()).toBe("before");
});

test("reasoning patches only send the suffix", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { command, attach, jobs } = harness();
  await command(send("a"));
  const events: ChatEvent[] = [];
  await attach("a", (event) => events.push(event));
  for (const text of ["thinking", "thinking more"]) {
    await jobs[0]?.update([{ type: "reasoning", state: "streaming", text }], [], false);
    vi.advanceTimersByTime(50);
  }
  expect(events.at(-1)).toMatchObject({
    changes: expect.arrayContaining([{ type: "text", index: 0, text: " more" }]),
  });
  await command({ type: "clear" });
});

test("commands serialize per conversation; stale stop, late model updates and a fourth job cannot replace it", async () => {
  const { command, store, jobs } = harness();
  await Promise.all([command(send("a")), command(send("a", "Again"))]);
  const old = jobs[0];
  if (!old) throw Error("missing run");
  expect(old.signal.aborted).toBe(true);
  await old.update([{ type: "text", text: "late" }], [], true);
  const chat = await store.get("a");
  expect(chat?.messages).toHaveLength(4);
  expect(chat?.messages[1]).toMatchObject({ parts: [], metadata: { turn: { status: "stopped" } } });
  const last = chat?.messages.at(-1);
  if (!last || !("runId" in last.metadata)) throw Error("missing answer");
  const stop = { type: "stop" as const, id: "a", answerId: last.id, runId: last.metadata.runId };
  await command({ ...stop, runId: "old" });
  await command({ ...stop, answerId: "old" });
  expect(jobs[1]?.signal.aborted).toBe(false);
  await Promise.all([command(send("b")), command(send("c"))]);
  expect(await command(send("d"))).toEqual({ ok: false, reason: "busy" });
  expect(await store.get("d")).toBeUndefined();
  await command(stop);
  expect(jobs[1]?.signal.aborted).toBe(true);
  await command({ type: "clear" });
});

test("a reconnect sees a snapshot and only new text; detaching does not cancel; only active jobs ping", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { command, attach, jobs, ping, store } = harness();
  await command(send("a"));
  const job = jobs[0];
  if (!job) throw Error("missing run");
  const events: ChatEvent[] = [];
  const detach = await attach("a", (event) => events.push(event));
  await job.update([{ type: "text", text: "a" }], [], false);
  await job.update([{ type: "text", text: "ab" }], [], false);
  vi.advanceTimersByTime(50);
  expect(events.map((event) => event.type)).toEqual(["snapshot", "patch"]);
  detach();
  vi.advanceTimersByTime(20_000);
  expect(ping).toHaveBeenCalledTimes(1);
  expect(job.signal.aborted).toBe(false);
  await attach("a", (event) => events.push(event));
  expect(events.at(-1)).toMatchObject({
    type: "snapshot",
    seq: 1,
    answer: { parts: [{ text: "ab" }] },
  });
  await job.update([{ type: "text", text: "abc" }], [], false);
  job.finish({ status: "done" });
  await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: "end" }));
  expect(events[3]).toMatchObject({
    type: "patch",
    seq: 2,
    changes: expect.arrayContaining([{ type: "text", index: 0, text: "c" }]),
  });
  expect((await store.get("a"))?.messages.at(-1)).toMatchObject({
    parts: [{ text: "abc" }],
    metadata: { turn: { status: "done" } },
  });
  vi.advanceTimersByTime(20_000);
  expect(ping).toHaveBeenCalledTimes(1);
});

test.each(["delete", "clear"] as const)(
  "%s wins over pending checkpoints and late completion",
  async (type) => {
    const { command, jobs, store } = harness();
    await command(send("a"));
    const job = jobs[0];
    if (!job) throw Error("missing run");
    const write = job.update([{ type: "text", text: "early" }], [], true);
    await command({ type, id: "a" });
    await write;
    await job.update([{ type: "text", text: "late" }], [], true);
    job.finish({ status: "done" });
    await command(send("a", "New"));
    expect((await store.get("a"))?.messages).toHaveLength(2);
    expect(jobs[1]?.messages).toHaveLength(2);
    await command({ type: "clear" });
  },
);

test("a fresh worker interrupts orphaned runs before idle; resume replaces the same answer with a new run", async () => {
  const { command, store, options } = harness();
  await command(send("a"));
  const previous = (await store.get("a"))?.messages.at(-1);
  if (!previous || !("runId" in previous.metadata)) throw Error("missing answer");
  const restarted = createRuntime(options);
  const receive = vi.fn();
  await restarted.attach("a", receive);
  expect(receive).toHaveBeenCalledWith({ type: "idle" });
  expect((await store.get("a"))?.status).toBe("interrupted");
  await restarted.command({ type: "resume", id: "a", answerId: previous.id, windowId: 7 });
  const next = (await store.get("a"))?.messages.at(-1);
  expect(next?.id).toBe(previous.id);
  expect(next?.metadata).not.toMatchObject({ runId: previous.metadata.runId });
  await restarted.command({ type: "clear" });
  await command({ type: "clear" });
});

test("revocation during a read stops only jobs that consumed that origin", async () => {
  const { command, jobs, revoke } = harness();
  await command(send("a"));
  await command(send("b"));
  jobs[0]?.onRead("https://first.test");
  jobs[0]?.onRead("https://second.test");
  revoke("https://first.test");
  expect(jobs[0]?.signal.aborted).toBe(true);
  expect(jobs[1]?.signal.aborted).toBe(false);
  await command({ type: "clear" });
});

test("a retried thought replaces its duration; stopping settles the unfinished one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1000);
  const { command, jobs, store } = harness();
  await command(send("timing"));
  const job = jobs[0];
  const answer = job?.messages.at(-1);
  if (!job || !answer || !("runId" in answer.metadata)) throw Error("missing answer");
  const thought = { type: "reasoning", text: "idea", state: "streaming" } as const;
  await job.update([thought], [], false);
  vi.setSystemTime(1200);
  await job.update([{ ...thought, state: "done" }, thought], [], true);
  vi.setSystemTime(1800);
  await job.update([], [], true);
  expect((await store.get("timing"))?.messages.at(-1)?.metadata).toMatchObject({
    work: { activeMs: 800, thoughts: [] },
  });
  await job.update([thought], [], false);
  vi.setSystemTime(1900);
  await job.update([{ ...thought, state: "done" }, thought], [], false);
  vi.setSystemTime(2200);
  await command({ type: "stop", id: "timing", answerId: answer.id, runId: answer.metadata.runId });
  expect((await store.get("timing"))?.messages.at(-1)?.metadata).toMatchObject({
    work: { activeMs: 1200, thoughts: [100, 300] },
  });
});

test("each approval is consumed once; the last decision starts exactly one continuation", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1000);
  const { command, jobs, store, attach } = harness();
  const request = send("a");
  await command({
    ...request,
    message: { ...request.message, metadata: { ...request.message.metadata, mode: "agent" } },
  });
  const first = jobs[0];
  if (!first) throw Error("missing run");
  const done = Promise.withResolvers<void>();
  await attach("a", (event) => {
    if (event.type === "end") done.resolve();
  });
  await first.update(
    [1, 2].map((tabId) => ({
      type: "tool-read_tab",
      input: { tabId },
      toolCallId: `call-${tabId}`,
      state: "approval-requested",
      approval: { id: `allow-${tabId}` },
    })),
    [],
    true,
  );
  vi.setSystemTime(2000);
  first.finish({ status: "waiting" });
  await done.promise;
  expect(await command({ type: "running" })).toMatchObject({ running: [] });
  const answer = (await store.get("a"))?.messages.at(-1);
  if (!answer || !("runId" in answer.metadata)) throw Error("no pending answer");
  const decision = {
    type: "decide" as const,
    id: "a",
    answerId: answer.id,
    approvalId: "allow-1",
    approved: true,
  };
  vi.setSystemTime(20000);
  await command(decision);
  await command({ ...decision, approved: false });
  expect(jobs).toHaveLength(1);
  const skip = { ...decision, approvalId: "allow-2", approved: false };
  vi.setSystemTime(30000);
  await Promise.all([command(skip), command(skip)]);
  expect(jobs).toHaveLength(2);
  expect(jobs[1]?.messages.at(-1)).toMatchObject({
    id: answer.id,
    parts: [{ approval: { approved: true } }, { approval: { approved: false } }],
  });
  await command({ type: "stop", id: "a", answerId: answer.id, runId: answer.metadata.runId });
  expect(jobs[1]?.signal.aborted).toBe(false);
  const resumed = jobs[1]?.messages.at(-1)?.metadata;
  if (!resumed || !("runId" in resumed)) throw Error("missing continuation");
  vi.setSystemTime(30400);
  await command({ type: "stop", id: "a", answerId: answer.id, runId: resumed.runId });
  expect((await store.get("a"))?.messages.at(-1)?.metadata).toMatchObject({
    work: { activeMs: 1400 },
  });
  await command({ type: "clear" });
});

test("a clear barrier discards a queued send, but not a later send", async () => {
  const { command, store, options } = harness();
  await Promise.all([
    command(send("a")),
    command(send("b")),
    command({ type: "clear" }),
    command(send("a", "After")),
  ]);
  expect(options.clearSelections).toHaveBeenCalledOnce();
  expect(await store.get("b")).toBeUndefined();
  expect((await store.get("a"))?.messages).toHaveLength(2);
  expect((await store.get("a"))?.title).toBe("After");
  await command({ type: "clear" });
});

test("one unreadable checkpoint cannot block recovery or deletion of other conversations", async () => {
  const { command, store, options } = harness();
  await command(send("a"));
  await command(send("b"));
  const broken = (await store.list())[0]?.id;
  if (!broken) throw Error("missing checkpoint");
  vi.spyOn(store, "get").mockRejectedValueOnce(new Error("invalid message"));
  const restarted = createRuntime(options);
  expect(await restarted.command({ type: "running" })).toEqual({ ok: true, running: [] });
  expect((await store.get(broken))?.status).toBe("running");
  expect((await store.get(broken === "a" ? "b" : "a"))?.status).toBe("interrupted");
  expect(await restarted.command({ type: "delete", id: broken })).toEqual({ ok: true });
  await command({ type: "clear" });
});

test("an answer records the model's display name and who wrote its state; another model gets none of it", async () => {
  const { command, jobs, store, attach, options, revoke } = harness();
  const named = testTarget({
    model: { ...testTarget().model, prefs: { ...testTarget().model.prefs, displayName: "Fast" } },
  });
  options.target = async () => ({ status: "ok", target: named });
  const request = send("a");
  await command({
    ...request,
    message: { ...request.message, metadata: { ...request.message.metadata, mode: "agent" } },
  });
  const first = jobs[0];
  if (!first) throw Error("missing run");
  expect(first.messages.at(-1)?.metadata).toMatchObject({
    model: "Fast",
    source: { provider: named.provider.id, model: "test", protocol: "chat" },
  });
  const done = Promise.withResolvers<void>();
  await attach("a", (event) => {
    if (event.type === "end") done.resolve();
  });
  await first.update(
    [
      { type: "reasoning", text: "thinking", state: "done", providerMetadata: { x: { sig: "s" } } },
      {
        type: "tool-read_tab",
        input: { tabId: 1 },
        toolCallId: "call-1",
        state: "approval-requested",
        approval: { id: "allow-1" },
        callProviderMetadata: { x: { id: "item" } },
      },
    ],
    [],
    true,
  );
  first.finish({ status: "waiting" });
  await done.promise;
  const answer = (await store.get("a"))?.messages.at(-1);
  if (!answer) throw Error("no answer");
  const other = testTarget({ model: { ...named.model, id: "other" } });
  options.target = async () => ({ status: "ok", target: other });
  await command({
    type: "decide",
    id: "a",
    answerId: answer.id,
    approvalId: "allow-1",
    approved: true,
  });
  const resumed = jobs[1]?.messages.at(-1);
  expect(resumed?.parts).toEqual([
    expect.not.objectContaining({ callProviderMetadata: expect.anything() }),
  ]);
  expect(resumed?.metadata).toMatchObject({ source: { model: "other" } });
  // The run stops when the address its calls go to is revoked.
  revoke("https://model.test");
  expect(jobs[1]?.signal.aborted).toBe(true);
  await command({ type: "clear" });
});

/** A run that stopped to ask, with the page it was looking at. */
async function asking() {
  const h = harness();
  const request = send("a");
  await h.command({
    ...request,
    message: { ...request.message, metadata: { ...request.message.metadata, mode: "agent" } },
  });
  const done = Promise.withResolvers<void>();
  await h.attach("a", (event) => {
    if (event.type === "end") done.resolve();
  });
  const doc = { tabId: 4, url: "https://hr.test/new", title: "", letter: "a", documentId: "d" };
  await h.jobs[0]?.update(
    [
      { type: "data-context", data: { docs: [doc], sites: [], opened: [] } },
      {
        type: "tool-act",
        toolCallId: "t",
        input: { steps: [{ do: "click", ref: "a1" }] },
        state: "approval-requested",
        approval: { id: "ask" },
      },
    ],
    [],
    true,
  );
  h.jobs[0]?.finish({ status: "waiting" });
  await done.promise;
  const answer = (await h.store.get("a"))?.messages.at(-1);
  if (!answer) throw Error("no pending answer");
  const decision = { type: "decide" as const, id: "a", answerId: answer.id, approvalId: "ask" };
  return { ...h, decision };
}

test("a step the reader did by hand is never kept as approved", async () => {
  const { command, jobs, decision } = await asking();
  await command({ ...decision, approved: false, self: true });
  expect(jobs[1]?.messages.at(-1)?.parts[1]).toMatchObject({
    state: "approval-responded",
    approval: { approved: false, reason: "self" },
  });
  await command({ type: "clear" });
});

test("a run that goes on still ends when a page it only looked at is revoked", async () => {
  const { command, jobs, decision, revoke } = await asking();
  await command({ ...decision, approved: true });
  expect(jobs[1]?.signal.aborted).toBe(false);
  revoke("https://hr.test");
  expect(jobs[1]?.signal.aborted).toBe(true);
  await command({ type: "clear" });
});

const videoRef = {
  at: Date.now(),
  tabId: 2,
  key: "youtube:aaaaaaaaaaa:1",
  documentId: "doc",
  revision: crypto.randomUUID(),
};

test("a video request keeps a bound reference, never accepts a supplied summary", () => {
  const video = { ref: videoRef, recipient: recipient(testTarget()) };
  const request = { ...send("a"), video };
  expect(commandSchema.parse(request)).toEqual(request);
  expect(commandSchema.safeParse({ ...request, video: { ...video, text: "forged" } }).success).toBe(
    false,
  );
});

test("changed video or model leaves the question unsent and does not save a conversation", async () => {
  const { command, store, jobs } = harness();
  try {
    for (const to of ["wrong", recipient(testTarget())]) {
      const video = { ref: videoRef, recipient: to };
      expect(await command({ ...send("a"), video })).toEqual({
        ok: false,
        reason: "video-changed",
      });
    }
    expect(jobs).toHaveLength(0);
    expect(await store.get("a")).toBeUndefined();
  } finally {
    await command({ type: "clear" });
  }
});

test("a verified video reference is one-shot; storage has only a source label", async () => {
  const { command, store, jobs } = harness();
  const resolve = vi
    .spyOn(handoff, "resolveVideoHandoff")
    .mockResolvedValue({ text: "private notes", start: 0, origin: "https://www.youtube.com" });
  try {
    const video = { ref: videoRef, recipient: recipient(testTarget()) };
    expect(await command({ ...send("video"), video })).toMatchObject({ ok: true });
    expect(jobs[0]?.video).toEqual(videoRef);
    const saved = await store.get("video");
    expect(saved?.messages[0]?.metadata).toMatchObject({ video: { key: videoRef.key, start: 0 } });
    expect(JSON.stringify(saved)).not.toContain(videoRef.revision);
    expect(JSON.stringify(saved)).not.toContain("private notes");
    expect(await command(send("video", "More"))).toMatchObject({ ok: true });
    expect(jobs[1]?.video).toBeUndefined();
    expect(resolve).toHaveBeenCalledTimes(1);
  } finally {
    resolve.mockRestore();
    await command({ type: "clear" });
  }
});
