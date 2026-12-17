/**
 * Ready queue and slots for one run (KAN-29). A node is ready when every node it depends on is done.
 * Ready nodes start in queue order: the plan's node order, with re-queued nodes (automatic revision) first.
 * The caller chooses how many run at once (KAN-40: default 4).
 */
export class ReadyQueue {
  private readonly pending: string[];
  private readonly done: Set<string>;
  constructor(private readonly deps: ReadonlyMap<string, readonly string[]>, order: readonly string[], done: Iterable<string> = []) {
    this.done = new Set(done);
    this.pending = order.filter(id => !this.done.has(id));
  }
  get size(): number { return this.pending.length; }
  isDone(id: string): boolean { return this.done.has(id); }
  /** Waiting in the queue (not started, not dropped). */
  isPending(id: string): boolean { return this.pending.includes(id); }
  /** Removes pending nodes that must never start (descendants of a failed node). */
  drop(ids: Iterable<string>): void {
    const gone = new Set(ids);
    for (let i = this.pending.length - 1; i >= 0; i--) if (gone.has(this.pending[i]!)) this.pending.splice(i, 1);
  }
  /** The first pending node whose dependencies are all done, removed from the queue; null if none is ready. */
  take(): string | null {
    const i = this.pending.findIndex(id => (this.deps.get(id) ?? []).every(d => this.done.has(d)));
    return i < 0 ? null : this.pending.splice(i, 1)[0]!;
  }
  complete(id: string): void { this.done.add(id); }
  /** Puts nodes back at the front, in the given order, as not done. */
  requeue(ids: readonly string[]): void {
    for (const id of ids) this.done.delete(id);
    this.pending.unshift(...ids);
  }
}

/**
 * Runs queued nodes with at most `limit` at once. `run` resolves true when the node is done, false when it re-queued itself.
 * Before each start the signal is checked. If nothing is running and nothing is ready, it fails with DEPENDENCY_ERROR.
 * The first error stops new starts; it is raised once running nodes settle.
 */
export function runSlots(queue: ReadyQueue, limit: number, signal: AbortSignal, run: (id: string) => Promise<boolean>): Promise<void> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  return new Promise((resolve, reject) => {
    let active = 0, failed = false, failure: unknown;
    const fail = (e: unknown) => { if (!failed) { failed = true; failure = e; } };
    const pump = () => {
      if (!failed) {
        try {
          while (active < limit && queue.size) {
            signal.throwIfAborted();
            const id = queue.take();
            if (id === null) { if (active) break; throw new Error('DEPENDENCY_ERROR'); }
            let started: Promise<boolean>;
            // A run that throws instead of rejecting is the first error: no further start.
            try { started = run(id); } catch (e) { fail(e); break; }
            active++;
            started.then(ok => { if (ok) queue.complete(id); }, fail).finally(() => { active--; pump(); });
          }
        } catch (e) { fail(e); }
      }
      if (active) return;
      if (failed) reject(failure); else if (!queue.size) resolve();
    };
    pump();
  });
}

/** Serializes checkpoint writes: each save starts after the previous one settles, in call order. */
export function saveQueue<T>(save: (value: T) => Promise<void>): (value: T) => Promise<void> {
  let last: Promise<unknown> = Promise.resolve();
  return value => {
    const next = last.then(() => save(value));
    last = next.catch(() => {});
    return next;
  };
}
