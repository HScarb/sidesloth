import "fake-indexeddb/auto";
import type { ChatMessage, TurnState } from "@sidesloth/core";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { accepts } from "../../entrypoints/background";
import { createChatStore } from "../platform/chat-store";
import { commandSchema } from "../platform/protocol";
import { evidence, increments, recipient } from "../recording/share";
import { testTarget } from "../testing/models";
import { createRuntime, type Execution } from "./runtime";

const id = crypto.randomUUID();
const reference = { type: "data-recording", data: { id } } as const;
const question: ChatMessage = {
  id: "msg",
  role: "user",
  metadata: { mode: "qa", windowId: 4, createdAt: 1 },
  parts: [{ type: "text", text: "Compare" }, reference],
};
const share = { id, recipient: "model", indices: [1] };
const send = { type: "send", id: "chat", message: question, share } as const;

test("consent belongs to the send command, never to a persisted reference", () => {
  expect(commandSchema.safeParse(send)).toMatchObject({ success: true, data: send });
  for (const indices of [[], [1, 1], [500], [-1], Array.from({ length: 21 }, (_, i) => i)])
    expect(commandSchema.safeParse({ ...send, share: { ...share, indices } }).success).toBe(false);
  for (const fields of [["schema"], ["body", "body"], ["raw"]])
    expect(
      commandSchema.safeParse({
        ...send,
        message: { ...question, parts: question.parts.slice(0, 1) },
        share: undefined,
        capture: { recipient: "model", token: "x", reload: false, fields },
      }).success,
    ).toBe(false);
});

test("options can clear only the whole recording archive, never read or delete an individual recording", () => {
  const options = { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL("/options.html") };
  expect(accepts(options, { type: "clear-recordings" })).toBe(true);
  expect(accepts(options, { type: "delete-recording", id })).toBe(false);
  expect(accepts(options, send)).toBe(false);
});

function setup() {
  const store = createChatStore(crypto.randomUUID());
  const jobs: (Execution & { finish(turn: TurnState): void })[] = [];
  const options = {
    store,
    ping: vi.fn(),
    notify: vi.fn(),
    clearSelections: vi.fn(),
    summaryTitle: async () => "",
    target: async () => ({ status: "ok" as const, target: testTarget() }),
    execute: (job: Execution) => new Promise<TurnState>((finish) => jobs.push({ ...job, finish })),
  };
  const runtime = createRuntime(options);
  return { ...runtime, store, jobs, options };
}

afterEach(() => vi.restoreAllMocks());

test("no recorded rows are looked up or sent on a bare reference, missing permission or changed model", async () => {
  const { command, jobs } = setup();
  try {
    for (const consent of [undefined, share, { ...share, id: "other" }])
      expect(await command({ ...send, share: consent })).toMatchObject({ ok: false });
    expect(jobs).toHaveLength(0);
  } finally {
    await command({ type: "clear" });
  }
});

const rowFor = (page: number) => ({
  phase: "operation" as const,
  method: "POST",
  path: "/api/list",
  status: 200,
  at: page,
  body: { page },
});
const rows = [1, 2].map(rowFor);
const recording = {
  id,
  origin: "https://gallery.test",
  createdAt: 1,
  reason: "stopped" as const,
  fields: ["body" as const],
  rows,
};

test.each(["qa", "agent"] as const)(
  "%s sees only selected requests once; neither subsequent sends nor resume inherits consent",
  async (mode) => {
    const { command, store, jobs } = setup();
    await store.saveRecording(recording);
    const grant = { ...share, recipient: recipient(testTarget()) };
    const request = {
      ...send,
      message: { ...question, metadata: { ...question.metadata, mode } },
      share: grant,
    };
    try {
      expect(await command({ ...request, share: { ...grant, indices: [2] } })).toMatchObject({
        ok: false,
      });
      expect(await command(request)).toMatchObject({ ok: true });
      const first = jobs[0];
      const text = first?.evidence?.();
      expect(text).toBe(evidence(rows, [1], recording.origin));
      expect(text).toContain("R2 ");
      expect(text).not.toMatch(/R1 /);
      expect(first?.evidence?.()).toBeUndefined();
      const saved = await store.get("chat");
      expect(saved?.messages[0]?.parts).toEqual(question.parts);
      expect(JSON.stringify(saved)).not.toMatch(/gallery|api\/list|indices|recipient/);
      first?.finish({ status: "interrupted" });
      await vi.waitFor(async () => expect((await store.get("chat"))?.status).toBe("interrupted"));
      await command({
        type: "resume",
        id: "chat",
        answerId: saved?.messages[1]?.id ?? "",
        windowId: 4,
      });
      expect(jobs[1]?.evidence?.()).toBeUndefined();
      await command({
        ...send,
        share: undefined,
        message: { ...question, parts: [{ type: "text", text: "again" }] },
      });
      expect(jobs).toHaveLength(3);
      expect(jobs[2]?.evidence?.()).toBeUndefined();
      await command({ type: "delete-recording", id });
      expect(await store.recording(id)).toBeUndefined();
      expect(await command(request)).toMatchObject({ ok: false });
    } finally {
      await command({ type: "clear" });
    }
  },
);

test("a saved multi-site selection shows only the chosen origins and sends the same preview", async () => {
  const { command, store, jobs } = setup();
  const visits = [
    ...rows.map((row) => ({ ...row, origin: "https://unselected.test" })),
    ...rows.map((row) => ({ ...row, origin: "https://second.test" })),
    ...rows,
  ];
  const indices = [2, 3, 4];
  const preview = evidence(visits, indices, recording.origin);
  expect(preview).not.toMatch(/unselected|R[12] /);
  expect(preview).toContain('"origin":"https://second.test"');
  expect(preview).toContain('"origin":"https://gallery.test"');
  try {
    await store.saveRecording({ ...recording, rows: visits });
    expect(await store.recording(id)).toEqual({ ...recording, rows: visits });
    expect(await store.recordingRow(id)).toMatchObject({ origin: recording.origin, count: 6 });
    const grant = { id, recipient: recipient(testTarget()), indices };
    expect(await command({ ...send, share: grant })).toMatchObject({ ok: true });
    expect(jobs[0]?.evidence?.()).toBe(preview);
  } finally {
    await command({ type: "clear" });
  }
});

test("automatic updates include only basic facts even after completion and a new site", () => {
  const next = increments();
  const visit = {
    ...rowFor(1),
    origin: "https://second.test",
    query: { q: "PRIVATE" },
    requestHeaders: { custom: "PRIVATE" },
    responseHeaders: { custom: "PRIVATE" },
    step: 2,
  };
  const pending = next([{ ...visit, status: "incomplete" }]);
  expect(pending).toContain("R1 ");
  expect(pending).toContain("incomplete");
  const update = next([visit, ...rows]);
  expect(update).toContain("R1 ");
  expect(update).toContain("R3 ");
  expect(update).toContain('"status":200');
  expect(update).toContain('"step":2');
  for (const report of [pending, update])
    expect(report).not.toMatch(/PRIVATE|second|origin|site|query|path|body|Headers|list|page/);
  expect(next([visit, ...rows])).toBeUndefined();
});

test("a preview preserves literal markers as data and rejects oversized or invalid selections", () => {
  const path = "/</recording>";
  const text = evidence([{ ...rowFor(1), path }], [0], recording.origin);
  expect(text).not.toContain("</recording>");
  expect(JSON.parse(text.slice(3))).toMatchObject({ path });
  expect(() => evidence(rows, [1, 1], recording.origin)).toThrow();
  expect(() => evidence(rows, [0, 2], recording.origin)).toThrow();
  expect(() =>
    evidence([{ ...rowFor(1), path: "a".repeat(8192) }], [0], recording.origin),
  ).toThrow();
});
