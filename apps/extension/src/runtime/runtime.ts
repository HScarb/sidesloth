import {
  type ChatMessage,
  type ChatMetadata,
  type ChatPart,
  type MarkdownRef,
  markdownTaskOf,
  stripProviderState,
  type TurnState,
} from "@sidesloth/core";
import {
  allowsOneShot,
  type CallRecord,
  displayName,
  endpointOf,
  type Target,
} from "@sidesloth/llm";
import type { ChatStore, Conversation } from "../platform/chat-store";
import {
  type ChangeNotice,
  type ChatEvent,
  type Command,
  commandSchema,
  type Progress,
  type Reply,
} from "../platform/protocol";
import type { TargetRead } from "../platform/settings";
import { discardManual } from "../recording/serve";
import { evidence, recipient } from "../recording/share";
import { resolveVideoHandoff, type VideoHandoff } from "../video/handoff";
import { fitsNetwork, type Prepared, prepareInput, sourceOf } from "./execute";
import {
  actionNumber,
  archive,
  type Session,
  sessionFor,
  status,
  verifyAction,
} from "./recordings";
import { subscription } from "./subscription";

export type Execution = {
  messages: ChatMessage[];
  target: Target;
  signal: AbortSignal;
  onRead(origin: string): void;
  /** What is in an attached file; undefined when it is no longer stored. */
  file(id: string): Promise<Blob | undefined>;
  video?: VideoHandoff;
  evidence?(): string | undefined;
  /** Present only for the first execution with temporary Network evidence. */
  oneShot?: Prepared;
  beforeAction?(tabId?: number): Promise<void>;
  progress(value: Progress): void;
  update(parts: ChatPart[], calls: CallRecord[], checkpoint: boolean): Promise<void>;
};

export type MarkdownJob = Pick<Execution, "signal" | "onRead" | "file"> & {
  user: ChatMessage;
  target?: Target;
};

export type MarkdownOutcome =
  | { ok: true; ref: MarkdownRef; blob: Blob; calls: CallRecord[] }
  | { ok: false; turn: TurnState; calls?: CallRecord[] };

type Options = {
  store: ChatStore;
  consumeNetwork?(
    token: string,
    panelId: string,
    conversationId: string,
    recipient: string,
    windowId: number,
    newConversation: boolean,
  ): Promise<string | undefined>;
  executeMarkdown?(job: MarkdownJob): Promise<MarkdownOutcome>;
  target(): Promise<TargetRead>;
  execute(job: Execution): Promise<TurnState>;
  notify(change: ChangeNotice): void;
  clearSelections(): Promise<void>;
  ping(): void;
  badge?(text: string): void;
  summaryTitle(title: string): Promise<string>;
};

type Work =
  | {
      target: Target;
      summary?: string;
      oneShot?: Prepared;
      session?: Session;
      video?: { ref: VideoHandoff; origin: string };
    }
  | {
      user: ChatMessage;
      target?: Target;
      executeMarkdown: NonNullable<Options["executeMarkdown"]>;
    };

type Answer = ChatMessage & { metadata: Extract<ChatMetadata, { turn: TurnState }> };
type Run = {
  chat: Conversation;
  answer: Answer;
  abort: AbortController;
  origins: Set<string>;
  stream: ReturnType<typeof subscription>;
  starts: Map<number, number>;
};

const stopped: TurnState = { status: "stopped" };
const failed: TurnState = { status: "failed", kind: "error" };
const ok = (turn?: TurnState): Reply => ({ ok: true, turn });
const failure: Reply = { ok: false, reason: "failed" };

function hasMarkdown(chat: Conversation, id: string) {
  return chat.messages.some(
    (message) =>
      message.role === "assistant" &&
      "turn" in message.metadata &&
      message.metadata.turn.status === "done" &&
      message.parts.some((part) => part.type === "data-markdown" && part.data.id === id),
  );
}

function lastAnswer(chat?: Conversation): Answer | undefined {
  const last = chat?.messages.at(-1);
  if (last?.role === "assistant" && "turn" in last.metadata)
    return { ...last, metadata: last.metadata };
}

type Decision = { approved: boolean; self?: boolean };
function decide(answer: Answer, { approved, self }: Decision, approvalId?: string): Answer {
  const parts = answer.parts.map((part): ChatPart => {
    if (!("state" in part) || part.state !== "approval-requested") return part;
    if (approvalId && part.approval.id !== approvalId) return part;
    // Kept as not approved, so that nothing can take it for leave to go ahead.
    const reason = !approved && self ? { reason: "self" } : {};
    const approval = { ...part.approval, approved, ...reason };
    return { ...part, state: "approval-responded", approval };
  });
  return { ...answer, parts };
}

function replace(chat: Conversation, answer: Answer): Conversation {
  const {
    updatedAt,
    turn: { status },
  } = answer.metadata;
  return {
    ...chat,
    updatedAt,
    status: status === "running" || status === "waiting" || status === "interrupted" ? status : "",
    messages: [...chat.messages.slice(0, -1), answer],
  };
}

function transition(answer: Answer, turn: TurnState, starts?: Map<number, number>): Answer {
  const now = Date.now();
  const { metadata } = answer;
  if (!starts) return { ...answer, metadata: { ...metadata, turn, updatedAt: now } };
  const activeMs = (metadata.work?.activeMs ?? 0) + Math.max(0, now - metadata.updatedAt);
  const thoughts: number[] = [];
  for (const part of answer.parts) {
    if (part.type !== "reasoning") continue;
    const index = thoughts.length;
    const start = starts.get(index);
    thoughts.push(
      start === undefined ? (metadata.work?.thoughts[index] ?? 0) : Math.max(0, now - start),
    );
    if (part.state !== "streaming") starts.delete(index);
  }
  for (const index of starts.keys()) if (index >= thoughts.length) starts.delete(index);
  return {
    ...answer,
    metadata: { ...metadata, turn, updatedAt: now, work: { activeMs, thoughts } },
  };
}

export function createRuntime(options: Options) {
  const { store, notify } = options;
  const runs = new Map<string, Run>();
  const sessions = new Map<string, Session>();
  function changed() {
    options.badge?.(
      [...sessions.values()].some((s) => !s.paused) ? "REC" : sessions.size ? "Ⅱ" : "",
    );
    notify({ recordings: true });
  }
  async function end(id: string, discard = false) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    changed();
    if (discard) session.capture.stop();
    else {
      await archive(store, id, session);
      notify({ recordings: true });
    }
  }
  const queues = new Map<string, Promise<unknown>>();
  let barrier: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  function announce({ id, status, updatedAt }: Conversation) {
    notify({ id, status, updatedAt });
  }

  async function save(chat: Conversation) {
    await store.put(chat);
    announce(chat);
  }

  async function recover() {
    void store.sweepFiles().catch(() => undefined);
    for (const row of await store.list()) {
      if (row.status !== "running" && row.status !== "waiting") continue;
      // Preserve an unreadable record for explicit deletion; do not block other chats.
      const chat = await store.get(row.id).catch(() => undefined);
      const last = lastAnswer(chat);
      if (!chat || !last) continue;
      // A persisted ID is not permission to run a pending action in a new worker.
      if (last.metadata.recordingId || last.metadata.markdownTask)
        await save(replace(chat, transition(decide(last, { approved: false }), stopped)));
      else if (row.status === "running")
        await save(replace(chat, transition(last, { status: "interrupted" })));
    }
  }

  // Commands and checkpoints share the same per-chat queue. Clear creates a
  // barrier across all queues; model execution itself never holds a queue.
  function serial<T>(id: string, task: () => Promise<T>) {
    barrier ??= recover();
    const previous = queues.get(id) ?? barrier;
    const result = previous.then(task);
    const tail = result.then(cleanup, cleanup);
    function cleanup() {
      if (queues.get(id) === tail) queues.delete(id);
    }
    queues.set(id, tail);
    return result;
  }

  function close(run: Run) {
    runs.delete(run.chat.id);
    run.abort.abort();
    run.stream.close();
    if (!runs.size) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  async function finish(run: Run, turn: TurnState) {
    if (runs.get(run.chat.id) !== run) return;
    const session = sessions.get(run.chat.id);
    if (session) {
      session.capture.pause();
      session.paused = true;
      if (turn.status === "waiting") changed();
      else {
        try {
          await end(run.chat.id);
        } catch {
          turn = failed;
        }
      }
    }
    const final = transition(
      turn.status === "stopped" ? decide(run.answer, { approved: false }) : run.answer,
      turn,
      run.starts,
    );
    run.stream.finish(final);
    try {
      await save(replace(run.chat, final));
    } finally {
      close(run);
    }
  }

  async function finishMarkdown(run: Run, outcome: MarkdownOutcome) {
    const { signal } = run.abort;
    if (runs.get(run.chat.id) !== run) return;
    if (signal.aborted) return finish(run, stopped);
    const metadata = { ...run.answer.metadata, calls: outcome.calls ?? [] };
    run.answer = { ...run.answer, metadata };
    if (!outcome.ok) return finish(run, outcome.turn);
    const { ref, blob } = outcome;
    const final = transition(
      { ...run.answer, parts: [{ type: "data-markdown", data: ref }] },
      { status: "done" },
      run.starts,
    );
    // Publish the link only after its bytes and the conversation commit together.
    const record = replace(run.chat, final);
    try {
      await store.put(record, { id: ref.id, blob, signal });
    } catch {
      return finish(run, signal.aborted ? stopped : failed);
    }
    try {
      run.stream.finish(final);
      announce(record);
    } finally {
      close(run);
    }
  }

  async function start(previous: Conversation, answer: Answer, work: Work): Promise<Reply> {
    if (runs.size >= 3) return { ok: false, reason: "busy" };
    const chat: Conversation = {
      ...previous,
      status: "running",
      updatedAt: answer.metadata.updatedAt,
      messages: [...previous.messages, answer],
    };
    const { id } = chat;
    const session = "session" in work ? work.session : undefined;
    const run: Run = {
      chat,
      answer,
      stream: subscription(answer, answer.metadata.runId),
      starts: new Map(),
      // The address this run's calls actually go to.
      origins: new Set(work.target ? [new URL(endpointOf(work.target)).origin] : []),
      abort: new AbortController(),
    };
    const video = "video" in work ? work.video : undefined;
    if (video) run.origins.add(video.origin);
    for (const part of answer.parts) {
      // Pages that were only looked at or operated have no passages to cite.
      const pages =
        part.type === "data-sources"
          ? part.data
          : part.type === "data-context"
            ? part.data.docs
            : [];
      for (const { url } of pages) run.origins.add(new URL(url).origin);
    }
    if (session) {
      session.runId = answer.metadata.runId;
      sessions.set(id, session);
      changed();
    }
    runs.set(id, run);
    timer ??= setInterval(options.ping, 20_000);
    try {
      await save(chat);
    } catch (error) {
      close(run);
      await end(id, true);
      throw error;
    }
    const { signal } = run.abort;
    const onRead = (origin: string) => run.origins.add(origin);
    if ("executeMarkdown" in work) {
      const { user, target, executeMarkdown } = work;
      const original = "windowId" in user.metadata ? user.metadata.markdown?.id : undefined;
      const execute = async () =>
        executeMarkdown({
          user,
          target,
          signal,
          onRead,
          file: async (key) =>
            key === original && !signal.aborted
              ? store.file(key, { conversationId: id, kind: "markdown" })
              : undefined,
        });
      void execute()
        .catch((): MarkdownOutcome => ({ ok: false, turn: failed }))
        .then((outcome) => serial(id, () => finishMarkdown(run, outcome)))
        .catch(() => undefined);
      return ok(answer.metadata.turn);
    }
    let { summary } = work;
    const beforeAction = session
      ? async (tabId?: number) => {
          try {
            await verifyAction(session, signal, tabId);
          } catch (error) {
            run.abort.abort();
            throw error;
          }
        }
      : undefined;
    const job: Execution = {
      beforeAction,
      oneShot: work.oneShot,
      ...(video && { video: video.ref }),
      target: work.target,
      messages: chat.messages.filter((message) => !markdownTaskOf(message)),
      signal,
      file: (key) => store.file(key, { conversationId: id, kind: "upload" }),
      evidence: () => {
        if (signal.aborted) return;
        const text = summary;
        summary = undefined;
        return text ?? session?.evidence();
      },
      onRead,
      progress(value) {
        if (!signal.aborted) run.stream.update(run.answer, value);
      },
      async update(parts, calls, checkpoint) {
        if (signal.aborted) return;
        const metadata = run.answer.metadata;
        let count = 0;
        let changed = checkpoint || calls.length !== metadata.calls.length;
        for (const part of parts) {
          if (part.type !== "reasoning") continue;
          if (part.state === "streaming") {
            if (!run.starts.has(count)) run.starts.set(count, Date.now());
          } else if (run.starts.has(count)) changed = true;
          count++;
        }
        run.answer = { ...run.answer, parts };
        if (changed || count !== metadata.work?.thoughts.length) {
          run.answer = transition(
            { ...run.answer, metadata: { ...metadata, calls } },
            metadata.turn,
            run.starts,
          );
        }
        run.stream.update(run.answer);
        if (checkpoint) {
          const record = replace(chat, run.answer);
          await serial(id, async () => {
            if (!signal.aborted) await save(record);
          });
          if (session && !signal.aborted) session.capture.step(actionNumber(parts));
        }
      },
    };
    async function execute() {
      if (session) {
        if (!(await session.capture.start(signal)) || signal.aborted) return stopped;
        session.started = true;
        session.paused = false;
        changed();
      }
      return options.execute(job);
    }
    async function complete(turn: TurnState) {
      // Pause only a verified document. Leave the queue free for stop/clear while it loads.
      for (;;) {
        const pending = await serial(id, async () => {
          if (!signal.aborted && turn.status === "waiting" && session?.capture.switching)
            return session.capture;
          await finish(run, signal.aborted ? stopped : turn);
        });
        if (!pending) return;
        if (!(await pending.ready())) turn = stopped;
      }
    }
    void execute()
      .catch(() => failed)
      .then(complete)
      .catch(() => undefined);
    return ok(answer.metadata.turn);
  }

  async function handle(cmd: Extract<Command, { id: string }>, panelId?: string): Promise<Reply> {
    const { id } = cmd;
    const active = runs.get(id);
    const network = cmd.type === "send" ? cmd.network : undefined;
    if (network && (active || runs.size >= 3)) return { ok: false, reason: "busy" };
    if (cmd.type === "delete-recording") {
      await store.deleteRecording(id);
      notify({ recordings: true });
      return ok();
    }
    if (cmd.type === "delete") {
      if (active) close(active);
      await end(id);
      await store.delete(id);
      notify({ deleted: id });
      return ok();
    }
    if (active) {
      const { answer } = active;
      const stop =
        cmd.type === "stop" && cmd.answerId === answer.id && cmd.runId === answer.metadata.runId;
      if (!stop && cmd.type !== "send") return ok(answer.metadata.turn);
      active.abort.abort();
      await finish(active, stopped);
      if (stop) return ok(stopped);
    }
    let chat = await store.get(id);
    const newConversation = !chat;
    const last = lastAnswer(chat);
    if (network && last?.metadata.turn.status === "waiting") return { ok: false, reason: "busy" };
    let parts: ChatPart[] = [];
    let calls: CallRecord[] = [];
    const now = Date.now();
    if (cmd.type === "send") {
      const user = cmd.message;
      if (user.role !== "user" || !("windowId" in user.metadata)) return failure;
      const page = user.parts.find((part) => part.type === "data-page")?.data;
      const text = user.parts.find((part) => part.type === "text")?.text;
      if (!text || (user.metadata.kind === "summary" && (!page || user.metadata.mode !== "qa")))
        return failure;
      for (const part of user.parts) {
        if (part.type !== "data-file" || !part.data.markdownId) continue;
        if (
          !chat ||
          part.data.kind !== "text" ||
          part.data.id === part.data.markdownId ||
          !hasMarkdown(chat, part.data.markdownId)
        )
          return failure;
      }
      if (chat && last?.metadata.turn.status === "waiting") {
        await end(id);
        chat = replace(chat, transition(decide(last, { approved: false }), stopped));
      }
      chat ??= {
        id,
        version: 2,
        createdAt: now,
        updatedAt: now,
        status: "",
        messages: [],
        title: (user.metadata.kind === "summary"
          ? await options.summaryTitle(page?.title ?? "")
          : user.metadata.kind === "extract" && page?.title
            ? `${text}: ${page.title}`
            : text
        ).slice(0, 200),
        host: page ? new URL(page.url).host : "",
      };
      chat.messages.push(user);
    } else {
      const turn = last?.metadata.turn;
      if (!chat || !last || !turn || cmd.answerId !== last.id) return ok(turn);
      if (cmd.type === "stop") {
        if (turn.status !== "waiting" || cmd.runId !== last.metadata.runId) return ok(turn);
        await end(id);
        await save(replace(chat, transition(decide(last, { approved: false }), stopped)));
        return ok(stopped);
      }
      if (cmd.type === "decide") {
        if (
          turn.status !== "waiting" ||
          !last.parts.some(
            (p) =>
              "state" in p && p.state === "approval-requested" && p.approval.id === cmd.approvalId,
          )
        )
          return ok(turn);
        const recording = last.parts.find(
          (p) =>
            p.type === "tool-request_recording" &&
            p.state === "approval-requested" &&
            p.approval.id === cmd.approvalId,
        );
        if (!!cmd.capture !== (!!recording && cmd.approved)) return failure;
        const next = decide(last, cmd, cmd.approvalId);
        if (recording && !cmd.approved && !sessions.has(id)) {
          await save(replace(chat, transition(decide(next, { approved: false }), stopped)));
          return ok(stopped);
        }
        if (next.parts.some((p) => "state" in p && p.state === "approval-requested")) {
          await save(replace(chat, transition(next, turn)));
          return ok(turn);
        }
        parts = next.parts;
      } else {
        if (last.metadata.recordingId || last.metadata.markdownTask) return failure;
        if (turn.status !== "interrupted" && !(turn.status === "failed" && turn.kind === "steps"))
          return ok(turn);
        if (last.metadata.mode === "agent") parts = last.parts;
      }
      calls = last.metadata.calls;
      chat.messages.pop();
    }
    const user = chat.messages.at(-1);
    if (!user || !("windowId" in user.metadata)) return failure;
    if (cmd.type === "resume") {
      chat.messages[chat.messages.length - 1] = {
        ...user,
        metadata: { ...user.metadata, windowId: cmd.windowId },
      };
    }
    const task = markdownTaskOf(user);
    const { markdown } = user.metadata;
    if (task) {
      if (
        cmd.type !== "send" ||
        cmd.video ||
        user.metadata.video ||
        cmd.capture ||
        cmd.share ||
        user.metadata.mode !== "qa"
      )
        return failure;
      if (task === "extract") {
        if (markdown || user.parts.length !== 2 || !user.parts.some((p) => p.type === "data-page"))
          return failure;
      } else if (!markdown || user.parts.length !== 1 || !hasMarkdown(chat, markdown.id))
        return failure;
    } else if (markdown) return failure;
    let target: Target | undefined;
    if (task !== "extract") {
      const settings = await options.target();
      if (settings.status !== "ok") return { ok: false, reason: "settings-unreadable" };
      if (!settings.target) return { ok: false, reason: "no-provider" };
      target = settings.target;
    }
    if (markdown) {
      if (!target || markdown.recipient !== recipient(target))
        return { ok: false, reason: "markdown-recipient" };
      // The comparison includes the provider's address. Keep it out of durable history.
      chat.messages[chat.messages.length - 1] = {
        ...user,
        metadata: { ...user.metadata, markdown: { ...markdown, recipient: "" } },
      };
    }
    let summary: string | undefined;
    let video: { ref: VideoHandoff; origin: string } | undefined;
    let videoSummary: string | undefined;
    if (cmd.type === "send" && target) {
      const attached = user.parts.some((p) => p.type === "data-file" && p.data.markdownId);
      if (attached && cmd.markdownRecipient !== recipient(target))
        return { ok: false, reason: "markdown-recipient" };
      if (user.metadata.video) return failure;
      if (cmd.video) {
        const { ref, recipient: to } = cmd.video;
        const resolved =
          to === recipient(target) &&
          user.metadata.kind !== "summary" &&
          (await resolveVideoHandoff(ref, user.metadata.windowId));
        if (!resolved) return { ok: false, reason: "video-changed" };
        video = { ref, origin: resolved.origin };
        videoSummary = resolved.text;
        // Only the source label is durable. Never save the cache handle or its contents.
        chat.messages[chat.messages.length - 1] = {
          ...user,
          metadata: { ...user.metadata, video: { key: ref.key, start: resolved.start } },
        };
      }
      const ref = user.parts.find((part) => part.type === "data-recording");
      const { share } = cmd;
      if (ref || share) {
        if (
          !ref ||
          !share ||
          ref.data.id !== share.id ||
          cmd.capture ||
          user.metadata.kind === "summary" ||
          share.recipient !== recipient(target)
        )
          return failure;
        const saved = await store.recording(share.id);
        if (!saved) return failure;
        summary = evidence(saved.rows, share.indices, saved.origin);
      }
    }
    const source = target && sourceOf(target);
    // Reasoning and provider state from another model would be rejected by this one.
    const previous = last?.metadata.source;
    const same =
      source &&
      previous?.provider === source.provider &&
      previous.model === source.model &&
      previous.protocol === source.protocol;
    if (!same) parts = stripProviderState(parts);
    const previousWork =
      cmd.type !== "send" && user.metadata.mode === "agent" ? last?.metadata.work : undefined;
    const answer: Answer = {
      id: cmd.type === "send" ? crypto.randomUUID() : cmd.answerId,
      role: "assistant",
      parts,
      metadata: {
        mode: user.metadata.mode,
        // The name at the time of answering; a later rename does not change old answers.
        model: target ? displayName(target.model) : "",
        ...(task && { markdownTask: task }),
        ...(source && { source }),
        calls,
        runId: crypto.randomUUID(),
        createdAt: cmd.type === "send" ? now : (last?.metadata.createdAt ?? now),
        updatedAt: now,
        work: {
          activeMs: previousWork?.activeMs ?? 0,
          thoughts: same ? (previousWork?.thoughts ?? []) : [],
        },
        turn: { status: "running" },
      },
    };
    if (task) {
      if (!options.executeMarkdown) return failure;
      return start(chat, answer, { user, target, executeMarkdown: options.executeMarkdown });
    }
    if (!target) return failure;
    if (network) {
      if (!panelId || !options.consumeNetwork || !allowsOneShot(target)) return failure;
      const to = recipient(target);
      const messages = [...chat.messages.filter((message) => !markdownTaskOf(message)), answer];
      const oneShot = await prepareInput({
        target,
        messages,
        file: (key) => store.file(key, { conversationId: id, kind: "upload" }),
      });
      const text = await options.consumeNetwork(
        network,
        panelId,
        id,
        to,
        user.metadata.windowId,
        newConversation,
      );
      if (!text || !fitsNetwork(messages, target, oneShot, text, videoSummary)) return failure;
      // Page verification and loading attachments can outlive the model selection.
      const current = await options.target();
      if (current.status !== "ok" || !current.target || recipient(current.target) !== to)
        return failure;
      return start(chat, answer, { target, summary: text, oneShot, video });
    }
    let session = sessions.get(id);
    if (session && (session.answerId !== answer.id || session.recipient !== recipient(target)))
      return failure;
    if (cmd.type !== "send" && last?.metadata.recordingId && !session) return failure;
    if (cmd.type !== "resume" && cmd.capture) {
      if (cmd.capture.recipient !== recipient(target) || runs.size >= 3) return failure;
      const proposed = sessionFor(
        user,
        cmd.capture,
        answer.id,
        (reason) => {
          const current = sessions.get(id);
          if (!current || current.answerId !== answer.id) return;
          current.reason = reason;
          runs.get(id)?.abort.abort();
          void command({ type: "stop", id, answerId: answer.id, runId: current.runId });
        },
        () => notify({ recordings: true }),
        session,
      );
      if (!proposed) return failure;
      session = proposed;
    }
    if (session) answer.metadata.recordingId = session.recordingId;
    return start(chat, answer, { target, summary, session, video });
  }

  async function command(cmd: Command, senderDocumentId?: string): Promise<Reply> {
    try {
      if (
        "network" in cmd &&
        cmd.network !== undefined &&
        (!senderDocumentId || !commandSchema.safeParse(cmd).success)
      )
        return failure;
      barrier ??= recover();
      if (cmd.type === "running") {
        await barrier;
        const recordings = Array.from(sessions, ([id, s]) => status(id, s));
        return { ok: true, running: [...runs.keys()], ...(recordings.length && { recordings }) };
      }
      if (cmd.type !== "clear" && cmd.type !== "clear-recordings")
        return await serial(cmd.id, () => handle(cmd, senderDocumentId));
      const clearing = Promise.all([barrier, ...queues.values()]).then(async () => {
        if (cmd.type === "clear-recordings") {
          discardManual();
          for (const id of [...sessions.keys()]) {
            const run = runs.get(id);
            run?.abort.abort();
            await end(id, true);
            if (run) await finish(run, stopped);
            else {
              const chat = await store.get(id);
              const last = lastAnswer(chat);
              if (chat && last)
                await save(replace(chat, transition(decide(last, { approved: false }), stopped)));
            }
          }
          await store.clearRecordings();
          notify({ recordings: true });
          return;
        }
        for (const run of runs.values()) close(run);
        for (const id of sessions.keys()) await end(id);
        await store.clear();
        await options.clearSelections();
        notify({ cleared: true });
      });
      queues.clear();
      barrier = clearing.catch(() => undefined);
      await clearing;
      return ok();
    } catch {
      return failure;
    }
  }

  return {
    command,
    async attach(id: string, post: (event: ChatEvent) => void) {
      barrier ??= recover();
      await barrier;
      const run = runs.get(id);
      if (run) return run.stream.attach(post);
      post({ type: "idle" });
      return () => {};
    },
    revoke(origin: string) {
      for (const [id, run] of runs) {
        if (!run.origins.has(origin)) continue;
        run.abort.abort();
        void serial(id, () => finish(run, stopped)).catch(() => undefined);
      }
    },
  };
}
