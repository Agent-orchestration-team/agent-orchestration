import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeDraft, MAX_RETRY_AFTER_MS, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { runModel } from '../src/run.js';
import type { Transport } from '../src/providers/http.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
const saved = () => ({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() });
const inputs = { proposals: '원본 A: 짧은 개발 기간. B: 높은 사용자 가치. C: 차별 기능.', requirements: '첨부 자료만 사용' };
function model(verdict: 'pass' | 'needs_revision' = 'pass', check?: (p: any) => void): StepCall {
  return async raw => {
    const p = JSON.parse(raw); check?.(p);
    const review = p.task.kind === 'final_review';
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, '단계 결과'])), verdict: review ? verdict : null, issues: review && verdict === 'needs_revision' ? ['근거 부족'] : [] });
  };
}
const signal = () => new AbortController().signal;
test('텍스트 그래프 실행 및 최종 검토에 원본 직접 전달', async () => {
  let seen = false;
  const r = await executeDraft(saved(), inputs, model('pass', p => {
    if (p.task.kind === 'final_review') { seen = true; assert.equal(p.inputs.source, inputs.proposals); assert.equal(p.inputs.data, '단계 결과'); }
  }), signal());
  assert.equal(r.status, 'completed'); assert.equal(r.steps.length, 5); assert.ok(seen); assert.equal(r.output.report, '단계 결과');
});
test('후속 단계 입력이 모이는 정도에 맞춰 중간 결과 예산을 전달하고 원본은 그대로 검토한다', async () => {
  let checkedWriter = false, checkedReview = false;
  const result = await executeDraft(saved(), inputs, model('pass', prompt => {
    if (prompt.node.id === 'write') {
      checkedWriter = true;
      // review consumes the original source, requirements and the written draft.
      assert.equal(prompt.target_output_chars.result, 8000);
    }
    if (prompt.task.kind === 'final_review') {
      checkedReview = true;
      assert.equal(prompt.target_output_chars, undefined);
      assert.equal(prompt.inputs.source, inputs.proposals);
    }
  }), signal());
  assert.ok(checkedWriter && checkedReview);
  assert.equal(result.status, 'completed');
});

test('커진 중간 결과는 절단하지 않고 검토 호출 전에 기존 문맥 한도로 차단한다', async () => {
  let reviewed = false;
  // review gets the original source and the draft; each fits alone (port output max 20,000), the sum does not.
  const result = await executeDraft(saved(), { ...inputs, proposals: '원'.repeat(19000) }, async (raw, sig) => {
    const prompt = JSON.parse(raw);
    if (prompt.task.kind === 'final_review') reviewed = true;
    const reply = JSON.parse(await model()(raw, sig));
    if (prompt.node.id === 'write') reply.outputs.result = '가'.repeat(20000);
    return JSON.stringify(reply);
  }, signal());
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'CONTEXT_LIMIT');
  assert.equal(result.diagnostic?.node_id, 'review');
  assert.equal(reviewed, false);
});

test('검토 수정 필요는 완료 출력 없이 중단', async () => {
  const r = await executeDraft(saved(), inputs, model('needs_revision'), signal());
  assert.equal(r.status, 'needs_review'); assert.deepEqual(r.output, {}); assert.equal(r.steps.at(-1)?.verdict, 'needs_revision');
});
test('입력 누락은 호출 전에 차단', async () => {
  let calls = 0;
  const r = await executeDraft(saved(), {}, async () => { calls++; return ''; }, signal());
  assert.equal(r.error, 'MISSING_INPUT'); assert.equal(calls, 0);
});
test('미지원 파일 포트 및 도구는 호출 전에 차단', async () => {
  const a = saved();
  a.response.workflow!.nodes[1]!.output_ports[0]!.type = 'file_ref';
  a.response.workflow!.nodes[2]!.input_ports[0]!.type = 'file_ref';
  let calls = 0; const call: StepCall = async () => { calls++; return ''; };
  assert.equal((await executeDraft(a, inputs, call, signal())).error, 'TEXT_PORTS_ONLY');
  const b = saved(); b.request = structuredClone(DEMO_REQUEST);
  b.request.tools.push({ id: 'read', description: 'read', capabilities: ['file_read'] });
  b.response.workflow!.nodes[1]!.task!.required_tools.push('read');
  assert.equal((await executeDraft(b, inputs, call, signal())).error, 'TOOLS_NOT_SUPPORTED');
  assert.equal(calls, 0);
});
test('잘못된 모델 JSON은 실패하고 원문 오류를 저장하지 않음', async () => {
  const r = await executeDraft(saved(), inputs, async () => 'secret-invalid', signal());
  assert.equal(r.status, 'failed'); assert.equal(r.error, 'MODEL_INVALID_JSON'); assert.ok(!JSON.stringify(r).includes('secret-invalid'));
});
test('필수 출력 포트 누락 차단', async () => {
  const r = await executeDraft(saved(), inputs, async () => JSON.stringify({ outputs: {}, verdict: null, issues: [] }), signal());
  assert.equal(r.status, 'failed'); assert.equal(r.steps.length, 0);
});
test('취소 후 다음 작업 호출 없음', async () => {
  const abort = new AbortController(); let calls = 0;
  const r = await executeDraft(saved(), inputs, async raw => { calls++; abort.abort(); return model()(raw, abort.signal); }, abort.signal);
  assert.equal(r.status, 'cancelled'); assert.equal(calls, 1); assert.deepEqual(r.output, {});
});
test('문맥 한도 초과 시 자르거나 원본을 생략하지 않음', async () => {
  let calls = 0;
  // summarize receives both inputs; each is within the 20,000 limit but their sum is not.
  const r = await executeDraft(saved(), { proposals: '가'.repeat(20000), requirements: '나'.repeat(20000) }, async () => { calls++; return ''; }, signal());
  assert.equal(r.error, 'CONTEXT_LIMIT'); assert.equal(calls, 0);
  assert.match(r.diagnostic!.message, /40,000자/);
});
test('20,000자 입력 하나를 받는 단계는 문맥 한도 안에서 실행한다', async () => {
  // Markdown-like text: newlines and quotes grow under JSON escaping.
  const long = ('# 제목\n"인용" 본문 '.repeat(2000)).slice(0, 20000);
  assert.equal(long.length, 20000);
  let longest = 0;
  const r = await executeDraft(saved(), { ...inputs, proposals: long }, model('pass', p => {
    longest = Math.max(longest, JSON.stringify(p).length);
    if (p.task.kind === 'final_review') assert.equal(p.inputs.source, long);
  }), signal());
  assert.equal(r.status, 'completed'); assert.equal(r.error, null);
  assert.ok(longest > 20000);
});
test('초안이 아닌 응답은 실행하지 않음', async () => {
  const a = saved(); a.outcome = 'needs_clarification';
  const r = await executeDraft(a, inputs, model(), signal()); assert.equal(r.status, 'failed'); assert.equal(r.steps.length, 0);
});

test('HTTP 오류와 실패 Node를 구분하고 공급자 원문은 노출하지 않음', async () => {
  const { AgentError } = await import('../src/types.js');
  const r = await executeDraft(saved(), inputs, async () => { throw new AgentError('API HTTP 401: secret-key'); }, signal());
  assert.equal(r.error, 'API_HTTP_401'); assert.equal(r.diagnostic?.node_id, 'summarize');
  assert.equal(r.diagnostic?.phase, 'model_call'); assert.ok(!JSON.stringify(r).includes('secret-key'));
});
test('단일 JSON 코드블록 응답은 파싱하고 일반 설명문은 거부', async () => {
  const r = await executeDraft(saved(), inputs, async (raw, sig) => '```json\n' + await model()(raw, sig) + '\n```', signal());
  assert.equal(r.status, 'completed');
  const bad = await executeDraft(saved(), inputs, async (raw, sig) => '설명\n' + await model()(raw, sig), signal());
  assert.equal(bad.error, 'MODEL_INVALID_JSON');
});
test('출력 계약 오류는 JSON 구문 오류와 별도로 기록', async () => {
  const r = await executeDraft(saved(), inputs, async () => JSON.stringify({ outputs: { result: { text: '잘못된 객체' } }, verdict: null, issues: [] }), signal());
  assert.equal(r.error, 'MODEL_OUTPUT_SCHEMA_INVALID');
  assert.ok(r.diagnostic?.fields.includes('outputs.result: invalid_type'));
});

test('일반 작업 verdict는 생략·문자열·객체여도 판정에 쓰지 않고 null로 정규화', async () => {
  for (const value of [undefined, 'pass', 'null', { status: 'done' }]) {
    const r = await executeDraft(saved(), inputs, async (raw, sig) => {
      const answer = JSON.parse(await model()(raw, sig));
      if (JSON.parse(raw).task.kind !== 'final_review') {
        if (value === undefined) delete answer.verdict; else answer.verdict = value;
      }
      return JSON.stringify(answer);
    }, signal());
    assert.equal(r.status, 'completed');
    assert.ok(r.steps.slice(0, -1).every(s => s.verdict === null));
  }
});
test('최종 검토 verdict 누락·null·잘못된 문자열은 계속 차단', async () => {
  for (const value of [undefined, null, 'done']) {
    const r = await executeDraft(saved(), inputs, async (raw, sig) => {
      const answer = JSON.parse(await model()(raw, sig));
      if (JSON.parse(raw).task.kind === 'final_review') {
        if (value === undefined) delete answer.verdict; else answer.verdict = value;
      }
      return JSON.stringify(answer);
    }, signal());
    assert.equal(r.status, 'failed'); assert.equal(r.error, 'MODEL_OUTPUT_SCHEMA_INVALID');
    assert.equal(r.diagnostic?.node_id, 'review'); assert.deepEqual(r.output, {});
  }
});

test('검토 의견·원본·이전 초안으로 작성만 수정하고 재검토 통과', async () => {
  let reviews = 0; let revisions = 0;
  const r = await executeDraft(saved(), inputs, async (raw, sig) => {
    const p = JSON.parse(raw), answer = JSON.parse(await model()(raw, sig));
    if (p.revision) {
      revisions++;
      assert.equal(p.revision.original_inputs.proposals, inputs.proposals);
      assert.equal(p.revision.previous_outputs.result, '단계 결과');
      assert.deepEqual(p.revision.issues, ['누락된 B 특성을 반영']);
      assert.deepEqual(p.inputs, {}); // 원본·초안을 전달하며 낡은 요약을 중복 전송하지 않음
      answer.outputs.result = '수정된 보고서';
    }
    if (p.task.kind === 'final_review') {
      reviews++;
      if (reviews === 1) { answer.verdict = 'needs_revision'; answer.issues = ['누락된 B 특성을 반영']; }
      else { assert.equal(p.inputs.data, '수정된 보고서'); answer.outputs.result = '최종 보고서'; }
    }
    return JSON.stringify(answer);
  }, signal());
  assert.equal(r.status, 'completed'); assert.equal(r.revisions, 1); assert.equal(revisions, 1);
  assert.deepEqual(r.steps.map(s => s.node_id), ['summarize','compare','recommend','write','review','write','review']);
  assert.equal(r.steps[5]!.attempt, 2); assert.equal(r.output.report, '최종 보고서');
});
test('계속 수정 필요면 기본 2회에서 중단하고 모든 시도 보존', async () => {
  const r = await executeDraft(saved(), inputs, model('needs_revision'), signal());
  assert.equal(r.revisions, 2); assert.equal(r.steps.length, 9); assert.equal(r.status, 'needs_review');
  assert.deepEqual(r.steps.filter(s => s.node_id === 'review').map(s => s.attempt), [1,2,3]);
  assert.deepEqual(r.output, {});
});
test('수정 0회 옵션으로 기존 보류 동작 유지', async () => {
  const r = await executeDraft(saved(), inputs, model('needs_revision'), signal(), { maxRevisions: 0 });
  assert.equal(r.revisions, 0); assert.equal(r.steps.length, 5); assert.equal(r.status, 'needs_review');
});
test('수정 중 취소와 모델 실패는 보류·완료로 덮지 않음', async () => {
  for (const cancel of [true, false]) {
    const abort = new AbortController();
    const r = await executeDraft(saved(), inputs, async (raw, sig) => {
      if (JSON.parse(raw).revision) { if (cancel) abort.abort(); throw new Error('private'); }
      return model('needs_revision')(raw, sig);
    }, abort.signal);
    assert.equal(r.status, cancel ? 'cancelled' : 'failed'); assert.equal(r.steps.length, 5);
    assert.deepEqual(r.output, {}); assert.ok(!JSON.stringify(r).includes('private'));
  }
});
test('잘못된 수정 한도는 호출 전에 거부', async () => {
  let calls = 0;
  for (const maxRevisions of [-1, 4, 1.5, NaN]) {
    const r = await executeDraft(saved(), inputs, async () => { calls++; return ''; }, signal(), { maxRevisions });
    assert.equal(r.status, 'failed');
  }
  assert.equal(calls, 0);
});
test('모델 응답 크기 초과는 실행 기록에 MODEL_RESPONSE_TOO_LARGE와 원인 문구로 남는다', async () => {
  const { runModel } = await import('../src/run.js');
  const { MAX_RESPONSE_BYTES } = await import('../src/providers/http.js');
  const env = { OPENAI_API_KEY: 'test-openai', OPENAI_MODEL: 'test-gpt' };
  const big = () => new Response('{}', { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } });
  const r = await executeDraft(saved(), inputs, async (prompt, sig) => (await runModel('openai', prompt, env, async () => big(), { signal: sig })).text, signal());
  assert.equal(r.status, 'failed'); assert.equal(r.error, 'MODEL_RESPONSE_TOO_LARGE');
  assert.equal(r.diagnostic?.phase, 'model_call'); assert.match(r.diagnostic!.message, /크기 한도\(1MB\)/);
});

// KAN-54: 429·5xx 재시도. 실제 네트워크 없이 고정 HTTP 응답을 순서대로 돌려주는 Transport를 쓴다.
const retryEnv = { OPENAI_API_KEY: 'fake', OPENAI_MODEL: 'test-gpt' };
function scripted(failures: Response[]): { transport: Transport; calls: () => number } {
  let calls = 0;
  const transport: Transport = async (_url, init) => {
    calls++;
    const failure = failures.shift();
    if (failure) return failure;
    const p = JSON.parse(JSON.parse(String(init?.body)).input);
    const review = p.task.kind === 'final_review';
    const text = JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, '단계 결과'])), verdict: review ? 'pass' : null, issues: [] });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] });
  };
  return { transport, calls: () => calls };
}
const viaHttp = (transport: Transport): StepCall => async (prompt, sig, responseSchema) =>
  (await runModel('openai', prompt, retryEnv, transport, { signal: sig, ...(responseSchema ? { responseSchema } : {}) })).text;
const status = (code: number, headers: Record<string, string> = {}) => new Response('upstream', { status: code, headers });
function recordingSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => { waits.push(ms); } };
}

test('429에 Retry-After가 있으면 그 값만 기다리고 재시도 기록에 cause: retry를 남긴다', async () => {
  const http = scripted([status(429, { 'retry-after': '3' })]);
  const { waits, sleep } = recordingSleep();
  const r = await executeDraft(saved(), inputs, viaHttp(http.transport), signal(), {}, { sleep });
  assert.equal(r.status, 'completed');
  assert.deepEqual(waits, [3000], '지수 백오프 대신 서버 값만 쓴다');
  assert.equal(http.calls(), r.steps.length + 1); // 모델 단계마다 1회 + 재시도 1회
  assert.equal(r.retries?.length, 1);
  assert.deepEqual({ ...r.retries![0], at: undefined }, { cause: 'retry', node_id: r.steps[0]!.node_id, retry: 1, error: 'API_HTTP_429', delay_ms: 3000, delay_source: 'retry_after', at: undefined });
});

test('서버 대기 시간이 없는 5xx는 지수 백오프로 최대 2회 재시도한 뒤 성공한다', async () => {
  const http = scripted([status(503), status(502)]);
  const { waits, sleep } = recordingSleep();
  const r = await executeDraft(saved(), inputs, viaHttp(http.transport), signal(), {}, { sleep });
  assert.equal(r.status, 'completed');
  assert.deepEqual(waits, [1000, 2000]);
  assert.deepEqual(r.retries?.map(x => [x.cause, x.retry, x.error, x.delay_source]), [['retry', 1, 'API_HTTP_503', 'backoff'], ['retry', 2, 'API_HTTP_502', 'backoff']]);
});

test('2회 재시도 뒤에도 5xx면 더 부르지 않고 최종 실패와 재시도 기록을 남긴다', async () => {
  const http = scripted([status(500), status(500, { 'retry-after': '1' }), status(500), status(500)]);
  const { waits, sleep } = recordingSleep();
  const r = await executeDraft(saved(), inputs, viaHttp(http.transport), signal(), {}, { sleep });
  assert.equal(r.status, 'failed'); assert.equal(r.error, 'API_HTTP_500');
  assert.equal(r.diagnostic?.phase, 'model_call');
  assert.equal(http.calls(), 3, '최초 1회 + 재시도 2회');
  assert.deepEqual(waits, [1000, 1000]);
  assert.deepEqual(r.retries?.map(x => x.delay_source), ['backoff', 'retry_after']);
  assert.equal(r.steps.length, 0);
});

test('400·401·403·404는 재시도하지 않고 즉시 실패한다', async () => {
  for (const code of [400, 401, 403, 404]) {
    const http = scripted([status(code, { 'retry-after': '1' })]);
    const { waits, sleep } = recordingSleep();
    const r = await executeDraft(saved(), inputs, viaHttp(http.transport), signal(), {}, { sleep });
    assert.equal(r.status, 'failed'); assert.equal(r.error, `API_HTTP_${code}`);
    assert.equal(http.calls(), 1); assert.deepEqual(waits, []); assert.equal(r.retries, undefined);
  }
});

test('응답 형식 오류처럼 HTTP 상태가 아닌 실패는 재시도하지 않는다', async () => {
  let calls = 0;
  const { waits, sleep } = recordingSleep();
  const r = await executeDraft(saved(), inputs, async () => { calls++; return '산문 답변'; }, signal(), {}, { sleep });
  assert.equal(r.error, 'MODEL_INVALID_JSON'); assert.equal(calls, 1); assert.deepEqual(waits, []);
});

test('상한을 넘는 Retry-After는 짧게 기다리지 않고 원래 분류로 즉시 실패한다', async () => {
  const http = scripted([status(429, { 'retry-after': String(MAX_RETRY_AFTER_MS / 1000 + 1) })]);
  const { waits, sleep } = recordingSleep();
  const r = await executeDraft(saved(), inputs, viaHttp(http.transport), signal(), {}, { sleep });
  assert.equal(r.status, 'failed'); assert.equal(r.error, 'API_HTTP_429');
  assert.equal(http.calls(), 1); assert.deepEqual(waits, []);
});

test('재시도 기록은 대기 전에 저장되고 대기 중 취소하면 다시 부르지 않고 취소로 끝난다', async () => {
  const http = scripted([status(503)]);
  const controller = new AbortController();
  const saves: ExecutionRecord[] = [];
  const r = await executeDraft(saved(), inputs, viaHttp(http.transport), controller.signal, {}, {
    checkpoint: async rec => { saves.push(rec); },
    sleep: async (_ms, sig) => {
      assert.equal(saves.at(-1)?.retries?.[0]?.cause, 'retry', '대기 전에 재시도 시도가 저장되어야 한다');
      controller.abort(); sig.throwIfAborted();
    },
  });
  assert.equal(r.status, 'cancelled'); assert.equal(r.error, 'CANCELLED_OR_TIMEOUT');
  assert.equal(http.calls(), 1); assert.equal(r.retries?.length, 1);
});

test('전체 실행 제한 시간이 서버 대기 시간보다 먼저 끝나면 실제 대기를 중단한다', async () => {
  const http = scripted([status(429, { 'retry-after': '30' })]);
  const started = Date.now();
  const r = await executeDraft(saved(), inputs, viaHttp(http.transport), AbortSignal.timeout(100));
  assert.equal(r.status, 'cancelled'); assert.equal(r.error, 'CANCELLED_OR_TIMEOUT');
  assert.equal(http.calls(), 1);
  assert.ok(Date.now() - started < 5000, '30초 대기를 끝까지 기다리지 않는다');
});
