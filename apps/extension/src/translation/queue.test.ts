import { expect, test } from "vitest";
import { createQueue } from "./queue";

test("a lower global limit lets current batches finish, skipping cancelled waiters", () => {
  const slots = createQueue();
  const started: number[] = [];
  const jobs = Array.from({ length: 10 }, () => new AbortController());
  slots.resize(7);
  for (const [index, job] of jobs.entries()) slots.acquire(job.signal, () => started.push(index));
  expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);
  slots.resize(1);
  jobs[7]?.abort();
  for (const job of jobs.slice(0, 6)) job.abort();
  expect(started).toHaveLength(7);
  jobs[6]?.abort();
  expect(started.at(-1)).toBe(8);
  slots.resize(2);
  expect(started.at(-1)).toBe(9);
  for (const job of jobs) job.abort();
  const cancelled = AbortSignal.abort();
  slots.acquire(cancelled, () => started.push(10));
  expect(started).not.toContain(10);
});
