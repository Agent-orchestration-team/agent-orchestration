/**
 * Runs items at most `concurrency` at once, in order of start. No new item starts after a cancel, once `stopped` says so, or
 * after an item failed; the first failure is thrown when the running items have settled.
 */
export async function runPool(count: number, concurrency: number, signal: AbortSignal, stopped: () => boolean, run: (index: number, signal: AbortSignal) => Promise<void>): Promise<void> {
  const failed = new AbortController(), combined = AbortSignal.any([signal, failed.signal]), errors: unknown[] = [];
  let next = 0;
  const worker = async () => {
    while (next < count && !combined.aborted && !stopped()) {
      const index = next++;
      try { await run(index, combined); } catch (e) { errors.push(e); failed.abort(); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, count) }, worker));
  if (errors.length) throw errors[0];
}
