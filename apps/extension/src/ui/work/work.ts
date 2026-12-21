// Modified from ZCode v4/{conversationTurnWorkSegments,conversationAssistantWorkItems,conversationWorkDuration,chatLoadingVisibility}.ts,
// lib/workDuration.ts and ToolCallBlocks/QueuedSummaryContent.tsx (Apache-2.0).
import type { ChatPart, TurnState } from "@sidesloth/core";
import { language, msg } from "../i18n";

export type Tool = Extract<ChatPart, { type: `tool-${string}` }>;
export type Step = {
  index: number;
  part: Tool | Extract<ChatPart, { type: "reasoning" }>;
  thought?: number;
};
type Row =
  | { index: number; text: string }
  | { index: number; steps: Step[] }
  | { index: number; trimmed: true };
type Status = TurnState["status"];

export function workOf(parts: ChatPart[], status: Status) {
  const rows: Row[] = [];
  let thoughts = 0;
  for (const [index, part] of parts.entries()) {
    if (part.type === "data-trimmed") {
      rows.push({ index, trimmed: true });
      continue;
    }
    if (part.type === "text") {
      if (/\S/.test(part.text)) rows.push({ index, text: part.text });
      continue;
    }
    if (
      part.type !== "reasoning" &&
      part.type !== "tool-list_tabs" &&
      part.type !== "tool-read_tab"
    )
      continue;
    const thought = part.type === "reasoning" ? thoughts++ : undefined;
    if (part.type === "reasoning" && !/\S/.test(part.text)) continue;
    const step = { index, part, thought };
    const previous = rows.at(-1);
    if (previous && "steps" in previous) previous.steps.push(step);
    else rows.push({ index, steps: [step] });
  }
  const live = status === "running" || status === "waiting";
  const tail = rows.at(-1);
  const final = !live && tail && "text" in tail ? tail : undefined;
  return {
    rows,
    final,
    live,
    hasWork: rows.length > (final ? 1 : 0),
    expanded: !final || status !== "done",
  };
}

export function pending(part: Step["part"]) {
  return (
    part.state === "streaming" ||
    part.state === "input-streaming" ||
    part.state === "input-available" ||
    (part.state === "approval-responded" && part.approval.approved)
  );
}

export function activeStep(steps: Step[], running: boolean) {
  return running ? steps.findLast(({ part }) => pending(part)) : undefined;
}

export function statistics(steps: Step[], running: boolean) {
  const count = steps.filter((step) => step.part.type !== "reasoning").length;
  return count ? msg(running ? "steps_running" : "steps_done", String(count)) : msg("work_thought");
}

export function preview(text: string) {
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf("\n", end - 1) + 1;
    const line = text.slice(start, end).trim();
    if (line) return { key: start, text: line };
    end = start - 1;
  }
  return { key: 0, text: "" };
}

export function enqueue<Item extends { key: number }>(queue: Item[], item: Item) {
  if (queue.some((entry) => entry.key === item.key))
    return queue.map((entry) => (entry.key === item.key ? item : entry));
  return [...queue.slice(0, 1), item];
}

export function playback<Item>(queue: Item[], drift: number) {
  return drift > 250 ? queue.slice(-1) : queue;
}

export function duration(ms: number, running = false) {
  const seconds = running ? Math.max(0, Math.floor(ms / 1000)) : Math.max(1, Math.round(ms / 1000));
  const gap = language().startsWith("zh") ? " " : "";
  const result: string[] = [];
  const days = running ? 0 : Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) - days * 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) result.push(`${days}${gap}${msg("work_day")}`);
  if (hours) result.push(`${hours}${gap}${msg("work_hour")}`);
  if (minutes || (running && hours)) result.push(`${minutes}${gap}${msg("work_minute")}`);
  if (seconds % 60 || running) result.push(`${seconds % 60}${gap}${msg("work_second")}`);
  return (running ? result : result.slice(0, 2)).join(" ");
}

export function title(status: Status, ms?: number) {
  if (status === "stopped") return msg("step_stopped");
  if (status === "interrupted") return msg("history_interrupted");
  return ms === undefined ? msg("work_processed") : msg("work_done", duration(ms));
}
