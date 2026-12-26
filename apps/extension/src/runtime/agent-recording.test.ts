import "fake-indexeddb/auto";
import type { ChatMessage, ChatPart, TurnState } from "@sidesloth/core";
import { afterEach, expect, test, vi } from "vitest";
import { createChatStore } from "../platform/chat-store";
import * as capture from "../recording/capture";
import * as offers from "../recording/serve";
import { recipient } from "../recording/share";
import * as scope from "../recording/target";
import { testTarget } from "../testing/models";
import { createRuntime, type Execution } from "./runtime";

const page = {
  windowId: 4,
  tabId: 3,
  documentId: "initial",
  url: "https://gallery.test/list",
  origin: "https://gallery.test",
  pattern: "https://gallery.test/*",
  reloadAllowed: true,
};
const message: ChatMessage = {
  id: "user",
  role: "user",
  metadata: { mode: "agent", createdAt: 1, windowId: 4 },
  parts: [
    { type: "text", text: "compare" },
    { type: "data-page", data: { ...page, title: "Gallery" } },
  ],
};
const request = { type: "send", id: "chat", message } as const;
const grant = {
  token: "ready",
  reload: true,
  fields: ["body" as const],
  recipient: recipient(testTarget()),
};
const send = { ...request, capture: grant };
const recorded = [
  {
    phase: "operation" as const,
    at: 0,
    path: "/api/list",
    status: 200,
    method: "POST",
    body: { page: 2 },
  },
];
const ask = (upgrade = false): ChatPart[] => [
  {
    type: "tool-request_recording",
    toolCallId: "q",
    input: {},
    state: "approval-requested",
    approval: { id: "permission" },
  },
  {
    type: "data-approval",
    data: {
      reason: "recording",
      toolCallId: "q",
      upgrade,
      tabId: 3,
      url: page.url,
      title: "Gallery",
    },
  },
];

function setup() {
  const store = createChatStore(crypto.randomUUID());
  const jobs: (Execution & { finish(turn: TurnState): void })[] = [];
  const options = {
    store,
    ping: vi.fn(),
    notify: vi.fn(),
    clearSelections: vi.fn(),
    summaryTitle: async () => "",
    target: vi.fn(async () => ({ status: "ok" as const, target: testTarget() })),
    execute: (job: Execution) => new Promise<TurnState>((finish) => jobs.push({ ...job, finish })),
  };
  const runtime = createRuntime(options);
  const start = vi.fn(async (_signal: AbortSignal) => true);
  const stop = vi.fn(() => recorded);
  const pause = vi.fn();
  const upgrade = vi.fn(() => true);
  const offer = vi
    .spyOn(offers, "consumeOffer")
    .mockImplementation((token) => (token === "ready" ? page : undefined));
  const factory = vi.spyOn(capture, "createCapture").mockReturnValue({
    start,
    stop,
    pause,
    upgrade,
    fields: grant.fields,
    rows: recorded,
    page,
    step: vi.fn(),
    failure: "changed",
  });
  const wait = async (parts: ChatPart[]) => {
    const job = jobs.at(-1);
    if (!job) throw Error("missing job");
    await job.update(parts, [], true);
    job.finish({ status: "waiting" });
    await vi.waitFor(async () => expect((await store.get("chat"))?.status).toBe("waiting"));
    return {
      type: "decide" as const,
      id: "chat",
      answerId: job.messages.at(-1)?.id ?? "",
      approvalId: "permission",
      approved: true,
    };
  };
  return { ...runtime, jobs, store, options, start, stop, pause, upgrade, offer, factory, wait };
}

afterEach(() => vi.restoreAllMocks());

test("an Agent cannot act before readiness; stopping during reload invalidates its late result", async () => {
  const { command, start, store, jobs } = setup();
  const ready = Promise.withResolvers<boolean>();
  start.mockReturnValue(ready.promise);
  try {
    await command(send);
    expect(jobs).toHaveLength(0);
    const answer = (await store.get("chat"))?.messages.at(-1);
    if (!answer || !("runId" in answer.metadata)) throw Error("missing answer");
    await command({ type: "stop", id: "chat", answerId: answer.id, runId: answer.metadata.runId });
    ready.resolve(true);
    expect(start.mock.calls[0]?.[0].aborted).toBe(true);
    expect(jobs).toHaveLength(0);
  } finally {
    ready.resolve(false);
    await command({ type: "clear" });
  }
});

test("stale offer, another tab or provider and non-Agent preconfiguration never start or refresh", async () => {
  const { command, offer, factory, jobs } = setup();
  try {
    for (const capture of [
      { ...grant, token: "expired" },
      { ...grant, recipient: "another" },
    ])
      expect(await command({ ...send, capture })).toMatchObject({ ok: false });
    offer.mockReturnValue({ ...page, tabId: 5 });
    expect(await command(send)).toMatchObject({ ok: false });
    expect(
      await command({
        ...send,
        message: { ...message, metadata: { ...message.metadata, mode: "qa" } },
      }),
    ).toMatchObject({ ok: false });
    expect(factory).not.toHaveBeenCalled();
    expect(jobs).toHaveLength(0);
  } finally {
    await command({ type: "clear" });
  }
});

test("a recording approval needs a matching confirmation; duplicate approval cannot reload twice", async () => {
  const { command, wait, factory, jobs, store } = setup();
  try {
    await command(request);
    const decide = await wait(ask());
    expect(await command(decide)).toMatchObject({ ok: false });
    expect(jobs).toHaveLength(1);
    const accepted = { ...decide, capture: grant };
    await Promise.all([command(accepted), command(accepted)]);
    await vi.waitFor(() => expect(jobs).toHaveLength(2));
    expect(factory).toHaveBeenCalledTimes(1);
    expect(jobs[1]?.evidence?.()).toContain("R1 ");
    expect(jobs[1]?.evidence?.()).toBeUndefined();
    jobs[1]?.finish({ status: "done" });
    await vi.waitFor(async () => expect(await store.recordings(5)).toHaveLength(1));
    const saved = await store.get("chat");
    expect(saved?.messages.at(-1)?.metadata).toMatchObject({
      recordingId: (await store.recordings(5))[0]?.id,
    });
    expect(JSON.stringify(saved)).not.toContain("/api/list");
  } finally {
    await command({ type: "clear" });
  }
});

test("denying the initial request stops the answer without any new work", async () => {
  const { command, wait, jobs, store } = setup();
  try {
    await command(request);
    const decide = await wait(ask());
    await command({ ...decide, approved: false });
    expect(jobs).toHaveLength(1);
    expect((await store.get("chat"))?.messages.at(-1)?.metadata).toMatchObject({
      turn: { status: "stopped" },
    });
  } finally {
    await command({ type: "clear" });
  }
});

test("an upgrade pauses, reuses the recording without reload, then clear stops and fences late writes", async () => {
  const { command, wait, jobs, pause, upgrade, factory, start, store } = setup();
  try {
    await command(send);
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    const decide = await wait(ask(true));
    expect(pause).toHaveBeenCalled();
    expect(await command({ type: "running" })).toMatchObject({
      running: [],
      recordings: [{ paused: true }],
    });
    expect(await command({ ...decide, capture: grant })).toMatchObject({ ok: false });
    await command({ ...decide, capture: { ...grant, fields: ["body", "metrics"], reload: false } });
    expect(upgrade).toHaveBeenCalledWith(["body", "metrics"]);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(2);
    await command({ type: "clear-recordings" });
    expect(jobs[1]?.signal.aborted).toBe(true);
    jobs[1]?.finish({ status: "done" });
    expect((await store.get("chat"))?.status).toBe("");
    expect(await store.recordings(5)).toEqual([]);
  } finally {
    await command({ type: "clear" });
  }
});

test("losing the worker while paused invalidates the pending action, not just the network listener", async () => {
  const { command, wait, options, jobs } = setup();
  try {
    await command(send);
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    const decide = await wait([
      {
        type: "tool-read_tab",
        state: "approval-requested",
        toolCallId: "q",
        input: { tabId: 3 },
        approval: { id: "permission" },
      },
    ]);
    const restarted = createRuntime(options);
    await restarted.command(decide);
    expect(jobs).toHaveLength(1);
    expect((await options.store.get("chat"))?.messages.at(-1)?.metadata).toMatchObject({
      turn: { status: "stopped" },
    });
    await restarted.command({ type: "clear" });
  } finally {
    await command({ type: "clear" });
  }
});

test("a new endpoint cannot inherit a paused recording's grant, even for the same model", async () => {
  const { command, jobs, wait, options, start } = setup();
  try {
    await command(send);
    const choice = await wait(ask(true));
    const target = testTarget();
    target.provider.endpoints.chat = "https://different.test/v1";
    options.target.mockResolvedValue({ status: "ok", target });
    expect(await command({ ...choice, approved: false })).toEqual({ ok: false, reason: "failed" });
    expect(jobs).toHaveLength(1);
    expect(start).toHaveBeenCalledOnce();
  } finally {
    await command({ type: "clear" });
  }
});

test("action checks revalidate the document and stop on revocation before a later step", async () => {
  const { command, jobs, store } = setup();
  const probe = vi
    .spyOn(scope, "target")
    .mockResolvedValueOnce(page)
    .mockResolvedValue("permission");
  try {
    await command(send);
    const job = jobs[0];
    if (!job?.beforeAction) throw Error("Missing recording guard");
    await job.beforeAction(page.tabId);
    expect(probe).toHaveBeenCalledWith(page.windowId, expect.any(AbortSignal), true, page, true);
    await expect(job.beforeAction(page.tabId)).rejects.toThrow();
    expect(job.signal.aborted).toBe(true);
    expect(job.evidence?.()).toBeUndefined();
    job.finish({ status: "done" });
    await vi.waitFor(async () =>
      expect(await store.recordings(1)).toMatchObject([{ reason: "revoked" }]),
    );
  } finally {
    await command({ type: "clear" });
  }
});

test("a paused session revoked while the panel is closed cannot resume on a late approval", async () => {
  const { command, jobs, store, wait, factory } = setup();
  try {
    await command(send);
    const choice = await wait(ask(true));
    factory.mock.calls[0]?.[3]("revoked");
    await command({ ...choice, capture: { ...grant, fields: ["body", "query"], reload: false } });
    expect(jobs).toHaveLength(1);
    expect(await store.recordings(1)).toMatchObject([{ reason: "revoked" }]);
    expect((await store.get("chat"))?.messages.at(-1)?.metadata).toMatchObject({
      turn: { status: "stopped" },
    });
  } finally {
    await command({ type: "clear" });
  }
});
