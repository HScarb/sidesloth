// Solid's server build looks the same to most tests but never runs onSettled
// and tracks nothing, so the side panel's tests would pass on dead code.
import { createEffect, createRoot, createStore, flush, onSettled } from "solid-js";
import { expect, test } from "vitest";

test("tests run on Solid's reactive browser build", async () => {
  const seen: number[] = [];
  let settled = false;
  const dispose = createRoot((dispose) => {
    const [store, setStore] = createStore({ n: 1 });
    createEffect(
      () => store.n,
      (n) => {
        seen.push(n);
      },
    );
    onSettled(() => {
      settled = true;
      setStore((s) => {
        s.n = 2;
      });
    });
    return dispose;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  expect(settled).toBe(true);
  expect(seen).toEqual([1, 2]);
  dispose();
});
