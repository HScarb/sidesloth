// A video summary as text: citation numbers become times, and the one answer
// is split into the overall summary and the chapters.

const CITED = /\[\d+\]\(cite:(\d+)\)/g;
const MADE_UP = /\s*\[\d{1,4}(?:\s*,\s*\d{1,4})*\](?!\()/g;

/** 75 becomes "1:15", 3675 becomes "1:01:15". */
export function clock(seconds: number): string {
  const total = Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return hours ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}

/** [3](cite:3) becomes [2:15](time:135). Numbers that are no passage are dropped, never shown as times. */
export function linkTimes(text: string, starts: readonly (number | undefined)[]): string {
  return text.replace(MADE_UP, "").replace(CITED, (_, label: string) => {
    const start = starts[Number(label) - 1];
    return start === undefined ? "" : `[${clock(start)}](time:${Math.floor(start)})`;
  });
}

const HEADING = /^#{1,6}\s/;
const TIMED_HEADING = /^#{1,6}[^\S\n].*?\]\(time:(\d+)\)/;

/** Use the same boundaries for rendering and handoff. Even an untimed heading ends the previous chapter. */
export function splitChapters(chapters: string) {
  return chapters.split(/\n(?=#{1,6}\s)/).map((text) => {
    const start = Number(TIMED_HEADING.exec(text)?.[1]);
    return { text, start: Number.isSafeInteger(start) ? start : undefined };
  });
}

/**
 * Chapters start at the first heading with a time. Headings without one around
 * the summary are ones the model added on its own. Without any timed heading
 * everything is the summary.
 */
export function splitVideo(text: string): { summary: string; chapters: string } {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => TIMED_HEADING.test(line));
  const summary = at < 0 ? lines : lines.slice(0, at);
  const isFiller = (line: string | undefined) =>
    line !== undefined && (!line.trim() || HEADING.test(line));
  while (isFiller(summary[0])) summary.shift();
  while (isFiller(summary.at(-1))) summary.pop();
  return { summary: summary.join("\n"), chapters: at < 0 ? "" : lines.slice(at).join("\n").trim() };
}
