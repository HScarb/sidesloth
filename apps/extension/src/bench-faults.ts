// Deliberate slowness for the bench's self-test only. The fault build sets
// WXT_BENCH_FAULTS; in the production build the condition is the constant
// undefined, the minifier drops the loop, and verify-dist checks that the
// marker string below is absent.
export function benchStall(ms: number): void {
  if (!import.meta.env.WXT_BENCH_FAULTS) return;
  const end = performance.now() + ms;
  let spins = 0;
  while (performance.now() < end) spins++;
  Reflect.set(globalThis, "sidesloth-bench-fault", spins);
}
