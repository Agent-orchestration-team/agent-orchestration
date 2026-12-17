import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReadyQueue, runSlots, saveQueue } from '../src/execution/scheduler.js';

// Deterministic pseudo-random numbers, so a failing seed can be replayed.
function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; }; }
/** A random DAG: node i may depend on any earlier node. Returns deps and the node order. */
function randomDag(random: () => number, size: number) {
  const ids = Array.from({ length: size }, (_, i) => `n${i}`);
  const deps = new Map(ids.map((id, i) => [id, ids.slice(0, i).filter(() => random() < 0.3)]));
  return { ids, deps };
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
/**
 * Runs a schedule where every node waits on a promise the test resolves, in random order.
 * Records start order and checks the invariants on every start. No timers.
 */
async function drive(deps: Map<string, string[]>, ids: string[], limit: number, random: () => number) {
  const queue = new ReadyQueue(deps, ids);
  const finished = new Set<string>(), started: string[] = [], gates = new Map<string, () => void>();
  let active = 0, peak = 0;
  const done = runSlots(queue, limit, new AbortController().signal, async id => {
    // Invariant: never start before every dependency finished.
    for (const d of deps.get(id) ?? []) assert.ok(finished.has(d), `${id} started before ${d}`);
    started.push(id); active++; peak = Math.max(peak, active);
    await new Promise<void>(resolve => gates.set(id, resolve));
    active--;
    finished.add(id);
    return true;
  });
  let settled = false; void done.then(() => { settled = true; });
  while (!settled) {
    await flush();
    const open = [...gates.keys()];
    if (!open.length) continue;
    const pick = open[Math.floor(random() * open.length)]!;
    const resolve = gates.get(pick)!; gates.delete(pick); resolve();
  }
  await done;
  return { started, peak, finished };
}

test('스케줄러(동시 1개): 무작위 그래프 200개에서 선행 완료 전 시작 없음, 동시 1개, 모든 노드 한 번, 같은 입력이면 같은 시작 순서', async () => {
  const random = rng(29);
  for (let i = 0; i < 200; i++) {
    const { ids, deps } = randomDag(random, 2 + Math.floor(random() * 29));
    const a = await drive(deps, ids, 1, rng(i));
    const b = await drive(deps, ids, 1, rng(i + 1000));
    assert.equal(a.peak, 1);
    assert.deepEqual([...a.started].sort(), [...ids].sort());
    assert.deepEqual(a.started, b.started, 'start order depends only on the graph and node order');
    // With one slot the order is the first ready node in plan order each time.
    const done = new Set<string>(), expected: string[] = [];
    while (expected.length < ids.length) {
      const next = ids.find(id => !done.has(id) && deps.get(id)!.every(d => done.has(d)))!;
      expected.push(next); done.add(next);
    }
    assert.deepEqual(a.started, expected);
  }
});

test('스케줄러: 다시 넣은 노드는 맨 앞에서 다시 시작하고, 의존 노드는 그 뒤에만 시작', async () => {
  const deps = new Map([['input', []], ['a', ['input']], ['w', ['a']], ['r', ['w', 'input']], ['out', ['r']]]);
  const queue = new ReadyQueue(deps, ['a', 'w', 'r', 'out'], ['input']);
  const started: string[] = [];
  let again = true;
  await runSlots(queue, 1, new AbortController().signal, async id => {
    started.push(id);
    if (id === 'r' && again) { again = false; queue.requeue(['w', 'r']); return false; }
    return true;
  });
  assert.deepEqual(started, ['a', 'w', 'r', 'w', 'r', 'out']);
});

test('스케줄러: 순환이면 DEPENDENCY_ERROR, 취소되어 있으면 시작 없이 AbortError, 첫 오류 뒤에는 새로 시작하지 않음', async () => {
  const cyclic = new ReadyQueue(new Map([['a', ['b']], ['b', ['a']]]), ['a', 'b']);
  await assert.rejects(runSlots(cyclic, 1, new AbortController().signal, async () => true), /DEPENDENCY_ERROR/);
  const ac = new AbortController(); ac.abort();
  let calls = 0;
  await assert.rejects(runSlots(new ReadyQueue(new Map([['a', []]]), ['a']), 1, ac.signal, async () => { calls++; return true; }), { name: 'AbortError' });
  assert.equal(calls, 0);
  const started: string[] = [];
  await assert.rejects(runSlots(new ReadyQueue(new Map([['a', []], ['b', []]]), ['a', 'b']), 1, new AbortController().signal, async id => {
    started.push(id); throw new Error(`boom ${id}`);
  }), /boom a/);
  assert.deepEqual(started, ['a']);
  assert.throws(() => runSlots(new ReadyQueue(new Map(), []), 0, new AbortController().signal, async () => true), RangeError);
});

test('저장 줄 세우기: 저장이 늦게 끝나도 호출 순서대로 쓰고, 실패한 저장 뒤에도 다음 저장은 진행', async () => {
  const written: number[] = [], gates: (() => void)[] = [];
  const save = saveQueue(async (n: number) => {
    await new Promise<void>(resolve => gates.push(resolve));
    if (n === 2) throw new Error('disk');
    written.push(n);
  });
  const results = [1, 2, 3, 4].map(n => save(n).then(() => 'ok', () => 'fail'));
  // Only one save runs at a time; release them one by one.
  for (let i = 0; i < 4; i++) { await flush(); assert.equal(gates.length, 1); gates.shift()!(); }
  assert.deepEqual(await Promise.all(results), ['ok', 'fail', 'ok', 'ok']);
  assert.deepEqual(written, [1, 3, 4]);
});

test('runSlots: run이 동기로 던져도 자리가 풀리고 그 오류로 끝난다(새 시작 없음)', async () => {
  const queue = new ReadyQueue(new Map([['a', []], ['b', []]]), ['a', 'b']);
  const started: string[] = [];
  await assert.rejects(runSlots(queue, 1, new AbortController().signal, ((id: string) => { started.push(id); throw new Error(`sync ${id}`); }) as any), /sync a/);
  assert.deepEqual(started, ['a']);
});

test('runSlots: 동시 2 이상에서도 동기 예외 뒤에는 다음 노드를 시작하지 않는다', async () => {
  const queue = new ReadyQueue(new Map([['a', []], ['b', []], ['c', []]]), ['a', 'b', 'c']);
  const started: string[] = [];
  await assert.rejects(runSlots(queue, 2, new AbortController().signal, ((id: string) => { started.push(id); throw new Error(`sync ${id}`); }) as any), /sync a/);
  assert.deepEqual(started, ['a']);
});
