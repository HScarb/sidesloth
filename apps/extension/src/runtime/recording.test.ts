import "fake-indexeddb/auto";
import type { ChatMessage, TurnState } from "@sidesloth/core";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { accepts } from "../../entrypoints/background";
import { createChatStore } from "../platform/chat-store";
import { commandSchema } from "../platform/protocol";
import { evidence, increments, recipient } from "../recording/share";
import { testTarget } from "../testing/models";
import * as handoff from "../video/handoff";
import { execute } from "./execute";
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

afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

const network = {
  type: "send" as const,
  id: "chat",
  network: crypto.randomUUID(),
  message: { ...question, parts: question.parts.slice(0, 1) },
};
const panel = "trusted-panel";
const preview = 'R1 {"path":"/PRIVATE_NETWORK"}\nR7 {"path":"/last"}';

test("Network accepts only a send credential, never a preview, other task, consent or sender claim", () => {
  expect(commandSchema.parse(network)).toEqual(network);
  const page = { type: "data-page", data: { tabId: 2, url: "https://site.test/", title: "page" } };
  for (const bad of [
    { network: "" },
    { network: { text: preview } },
    { evidence: preview },
    { senderDocumentId: panel },
    { share },
    { message: question },
    { capture: { token: "x", fields: ["body"], reload: false, recipient: "model" } },
    ...["summary", "extract"].map((kind) => ({
      message: {
        ...network.message,
        parts: [...network.message.parts, page],
        metadata: { ...question.metadata, kind },
      },
    })),
  ])
    expect(commandSchema.safeParse({ ...network, ...bad }).success).toBe(false);
  for (const command of [
    { type: "resume", windowId: 4 },
    { type: "decide", approvalId: "a", approved: true },
    { type: "stop", runId: "r" },
  ])
    expect(
      commandSchema.safeParse({
        ...command,
        id: "chat",
        answerId: "answer",
        network: network.network,
      }).success,
    ).toBe(false);
});

test("Network checks the trusted sender and rejects duplicate or expired sends without interrupting a run", async () => {
  const { options, jobs, store } = setup();
  const consumeNetwork = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(preview);
  const { command } = createRuntime({ ...options, consumeNetwork });
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
  try {
    expect(await command(network)).toMatchObject({ ok: false });
    expect(consumeNetwork).not.toHaveBeenCalled();
    expect(await command(network, "other")).toMatchObject({ ok: false });
    expect(await store.get("chat")).toBeUndefined();
    const [first, duplicate] = await Promise.all([
      command(network, panel),
      command(network, panel),
    ]);
    expect(first.ok).toBe(true);
    expect(duplicate.ok).toBe(false);
    expect(consumeNetwork).toHaveBeenLastCalledWith(
      network.network,
      panel,
      "chat",
      recipient(testTarget()),
      4,
      true,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.signal.aborted).toBe(false);
    expect(jobs[0]?.evidence?.()).toBe(preview);
    expect(jobs[0]?.evidence?.()).toBeUndefined();
    jobs[0]?.finish({ status: "interrupted" });
    await vi.waitFor(async () => expect((await store.get("chat"))?.status).toBe("interrupted"));
    expect(await command(network, panel)).toMatchObject({ ok: false });
    expect(consumeNetwork).toHaveBeenLastCalledWith(
      network.network,
      panel,
      "chat",
      recipient(testTarget()),
      4,
      false,
    );
    const saved = await store.get("chat");
    await command({
      type: "resume",
      id: "chat",
      answerId: saved?.messages[1]?.id ?? "",
      windowId: 4,
    });
    expect(jobs).toHaveLength(2);
    expect(jobs[1]?.evidence?.()).toBeUndefined();
  } finally {
    await command({ type: "clear" });
  }
});

test("Network refuses an endpoint change during consent, even on the same host, and cannot dismiss an approval", async () => {
  const { options, store, jobs } = setup();
  let target = testTarget();
  const consumeNetwork = vi.fn(async () => {
    target = testTarget();
    target.provider.endpoints.chat = "https://model.test/changed";
    return preview;
  });
  const { command } = createRuntime({
    ...options,
    consumeNetwork,
    target: async () => ({ status: "ok", target }),
  });
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
  try {
    expect(await command(network, panel)).toMatchObject({ ok: false });
    expect(await store.get("chat")).toBeUndefined();
    expect(jobs).toHaveLength(0);
    await command({ type: "send", id: "chat", message: network.message });
    jobs[0]?.finish({ status: "waiting" });
    await vi.waitFor(async () => expect((await store.get("chat"))?.status).toBe("waiting"));
    expect(await command(network, panel)).toEqual({ ok: false, reason: "busy" });
    expect((await store.get("chat"))?.status).toBe("waiting");
    expect(consumeNetwork).toHaveBeenCalledTimes(1);
  } finally {
    await command({ type: "clear" });
  }
});

test.each(["qa", "agent"] as const)(
  "%s preflights actual attachments and instructions before accepting Network",
  async (mode) => {
    const { options, jobs, store } = setup();
    const target = testTarget();
    target.model.prefs.contextWindow = 8000;
    const { command } = createRuntime({
      ...options,
      target: async () => ({ status: "ok", target }),
      consumeNetwork: async () => `R1 ${"页".repeat(1000)}`,
    });
    const message = {
      ...network.message,
      metadata: { ...question.metadata, mode },
      parts: [
        ...network.message.parts,
        {
          type: "data-file" as const,
          data: {
            id: "file",
            mediaType: "text/plain",
            bytes: 9000,
            name: "data.txt",
            kind: "text" as const,
          },
        },
      ],
    };
    await store.addFiles("chat", [{ id: "file", blob: new Blob(["数".repeat(3000)]) }]);
    await fakeBrowser.storage.local.set({
      preferences: { uiLanguage: "en", systemPrompt: "例".repeat(1500) },
    });
    try {
      expect(await command({ ...network, message }, panel)).toMatchObject({ ok: false });
      expect(jobs).toHaveLength(0);
      expect(await store.get("chat")).toBeUndefined();
    } finally {
      await command({ type: "clear" });
    }
  },
);

test.each(["qa", "agent"] as const)(
  "%s sends the exact Network preview once and never stores provider error echoes",
  async (mode) => {
    const { options, store } = setup();
    const { command } = createRuntime({ ...options, execute, consumeNetwork: async () => preview });
    const message = { ...network.message, metadata: { ...question.metadata, mode } };
    const video = {
      ref: {
        at: Date.now(),
        tabId: 2,
        key: "youtube:aaaaaaaaaaa:1",
        documentId: "doc",
        revision: crypto.randomUUID(),
      },
      recipient: recipient(testTarget()),
    };
    vi.spyOn(handoff, "resolveVideoHandoff").mockResolvedValue({
      text: "VIDEO_NOTES",
      start: 0,
      origin: "https://www.youtube.com",
    });
    vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en");
    vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
    await fakeBrowser.storage.local.set({
      providers: { version: 2, providers: [testTarget().provider] },
    });
    const http = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: { message: preview } }), {
          status: 429,
          headers: { "Content-Type": "application/json", "retry-after-ms": "1" },
        }),
    );
    try {
      expect(await command({ ...network, message, video }, panel)).toMatchObject({ ok: true });
      await vi.waitFor(async () => expect((await store.get("chat"))?.status).toBe(""));
      expect(http).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(http.mock.calls[0]?.[1]?.body));
      expect(body.messages).toContainEqual({
        role: "user",
        content: `<recording>\n${preview}\n</recording>`,
      });
      expect(JSON.stringify(body.messages)).toContain("VIDEO_NOTES");
      const history = JSON.stringify(await store.get("chat"));
      expect(history).toContain("rate-limit");
      for (const forbidden of [network.network, "PRIVATE_NETWORK", "model.test", "VIDEO_NOTES"])
        expect(history).not.toContain(forbidden);
    } finally {
      await command({ type: "clear" });
    }
  },
);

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
