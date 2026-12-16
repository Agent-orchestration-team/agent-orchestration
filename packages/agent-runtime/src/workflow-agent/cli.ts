import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { printArgError } from 'agent-ai-execution/cli-args.js';
import { WorkflowSchema, type StepExecutor, type ToolApproval } from '../workflow/schema.js';
import { assertWorkflowConfig, workflowExecutor } from '../workflow/executors.js';
import { tokenLimit } from '../workflow/cost.js';
import { AgentError } from '../types.js';
import { withInjectedFailures } from './request-run.js';
import { formatReport, levelsOf, resumeFlags, runWorkflowAgent, type AgentReport } from './agent.js';
import { exitCodeOf, saveAgentReport } from './report-file.js';
import { llmReviewFor } from './llm-reviewer.js';
import { REVIEW_DEFAULT_NOTICE, reviewEnabled } from './request-run.js';
import { redactSecrets } from '../execution/report.js';

// 이 개발용 CLI에서는 추적 서비스로 원문을 전송하지 않습니다.
for (const key of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[key] = '';

const USAGE = `사용법: npm.cmd run workflow:agent:demo -- --definition workflows/work-step-chain.json "목표"
  --definition 파일     워크플로 JSON (기본 workflows/work-step-chain.json)
  --concurrency N       함께 실행할 독립 단계 수 1~4 (기본 1)
  --max-repairs N       단계당 자동 보완 횟수 0~3 (기본 2)
  --max-calls N         실행 전체 모델 호출 한도
  --max-minutes N       실행 전체 시간 한도(분)
  --out 파일            보고서 JSON 저장 위치 (기본 .local/agent-runs/<실행ID>.json)
  --llm-review          결과를 모델로 한 번 더 검토하고, 문제가 있으면 의견을 붙여 그 단계를 다시 씁니다(보완 횟수 안에서). 실행(live)은 기본으로 켜져 있고 데모는 꺼져 있습니다.
  --no-llm-review       모델 검토를 끕니다.
                        기본은 다른 단계가 읽지 않는 마지막 단계만 검토합니다. 검토 호출도 --max-calls·토큰 한도에 포함됩니다.
  --review-scope 범위   final(기본) | all | 단계ID,단계ID      --review-calls N  실행 전체 모델 검토 횟수 한도 (기본 6)
                        .env의 REVIEWER_PROVIDER·REVIEWER_MODEL로 검토에 다른 모델을 쓸 수 있습니다.
이어서 실행:
  --resume 보고서.json  완료된 단계는 다시 실행하지 않음 (목표는 보고서의 것을 사용)
  --answer 단계ID=답변   질문에 답함          --approve-tool 단계ID=도구  도구 승인
  --approve-gate 단계ID  reviewBefore 통과   --accept 단계ID           검토 의견이 남은 결과를 그대로 수락
  --fail-step 단계ID       그 단계를 일부러 실패시킴(모델 호출 없음, 복구 시험용)
  --partial-input 단계ID   앞 단계가 실패해도 확보한 결과로 계속 (없는 자료는 추정하지 않음)
  --deny-tool 단계ID=도구  승인 요청 거부 (그 단계는 실패, 읽는 단계는 막힘)
  --rerun-from 단계ID   그 단계와 뒤 단계를 재사용하지 않고 다시 실행
실행 전 검증: 실모델 실행은 설정·도구 허용·한도를 먼저 검사하고, 오류가 있으면 실행하지 않습니다 (--no-preflight로 끔).`;

function pairs(values: string[] | undefined, flag: string): [string, string][] {
  return (values ?? []).map(v => {
    const at = v.indexOf('=');
    if (at < 1 || at === v.length - 1) throw new AgentError(`${flag} 값은 단계ID=값 형식이어야 합니다.`);
    return [v.slice(0, at), v.slice(at + 1)];
  });
}
const number = (value: string | undefined, flag: string) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new AgentError(`${flag} 값은 숫자여야 합니다.`);
  return n;
};

try {
  const argv = process.argv.slice(2);
  const demo = argv[0] === '--demo';
  if (demo) argv.shift();
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      definition: { type: 'string' }, concurrency: { type: 'string' }, 'max-repairs': { type: 'string' }, 'max-calls': { type: 'string' },
      'max-minutes': { type: 'string' }, out: { type: 'string' }, resume: { type: 'string' }, answer: { type: 'string', multiple: true },
      'approve-tool': { type: 'string', multiple: true }, 'approve-gate': { type: 'string', multiple: true }, accept: { type: 'string', multiple: true }, 'partial-input': { type: 'string', multiple: true }, 'fail-step': { type: 'string', multiple: true },
      'deny-tool': { type: 'string', multiple: true }, 'rerun-from': { type: 'string' }, 'no-preflight': { type: 'boolean' }, help: { type: 'boolean' },
      'llm-review': { type: 'boolean' }, 'no-llm-review': { type: 'boolean' }, 'review-scope': { type: 'string' }, 'review-calls': { type: 'string' },
    },
  });
  if (values.help) { console.log(USAGE); process.exit(0); }
  const resume = values.resume ? JSON.parse(readFileSync(resolve(values.resume), 'utf8')) as AgentReport : undefined;
  if (resume && resume.recordVersion !== 1) throw new AgentError('지원하지 않는 보고서 형식입니다.');
  const goal = positionals.join(' ').trim() || resume?.goal;
  if (!goal) throw new AgentError(USAGE);
  if (resume && positionals.length && goal !== resume.goal) console.error('[안내] 목표가 보고서와 다르면 모든 단계를 처음부터 다시 실행합니다.');
  const file = values.definition ?? fileURLToPath(new URL('../../workflows/work-step-chain.json', import.meta.url));
  const parsed = WorkflowSchema.safeParse(JSON.parse(readFileSync(resolve(file), 'utf8')));
  if (!parsed.success) throw new AgentError('워크플로 정의 오류: 단계 ID 중복, Agent·공급자 이름, 필수 필드를 확인하세요.');
  const workflow = parsed.data;
  if (!demo) assertWorkflowConfig(workflow, process.env);

  const reviewOn = reviewEnabled(values, !demo);
  if (!reviewOn && (values['review-scope'] !== undefined || values['review-calls'] !== undefined))
    throw new AgentError('--review-scope와 --review-calls는 모델 검토가 켜져 있을 때만 쓸 수 있습니다(--llm-review).');
  const reviewCalls = number(values['review-calls'], '--review-calls');
  const review = reviewOn
    ? llmReviewFor(workflow, { demo, env: process.env, ...(values['review-scope'] !== undefined && { scope: values['review-scope'] }), ...(reviewCalls !== undefined && { maxCalls: reviewCalls }) })
    : undefined;
  if (reviewOn && !demo && !values['llm-review']) console.error(REVIEW_DEFAULT_NOTICE);
  const base: StepExecutor = workflowExecutor(demo ? 'demo' : 'live', demo ? {} : { onDelta: ({ delta }) => process.stderr.write(delta) });
  const executor: StepExecutor = withInjectedFailures(base, values['fail-step'] ?? []);
  const maxTokens = demo ? undefined : tokenLimit();
  const minutes = number(values['max-minutes'], '--max-minutes');
  const toolApprovals: Record<string, ToolApproval['tool'][]> = {};
  for (const [id, tool] of pairs(values['approve-tool'], '--approve-tool')) (toolApprovals[id] ??= []).push(tool as ToolApproval['tool']);

  const toolDenials: Record<string, ToolApproval['tool'][]> = {};
  for (const [id, tool] of pairs(values['deny-tool'], '--deny-tool')) (toolDenials[id] ??= []).push(tool as ToolApproval['tool']);

  const controller = new AbortController();
  process.on('SIGINT', () => controller.abort());
  if (demo) console.log('[DEMO] API 호출 없음. 에이전트의 실행 순서·검토·재개는 실제로 동작하며 단계별 답변은 고정 시나리오입니다.');
  console.log(`실행 계획(동시 실행 가능 묶음): ${levelsOf(workflow.steps).map(l => `[${l.join(', ')}]`).join(' → ')}`);

  const concurrency = number(values.concurrency, '--concurrency'), maxRepairs = number(values['max-repairs'], '--max-repairs');
  const maxModelCalls = number(values['max-calls'], '--max-calls');
  const report = await runWorkflowAgent(workflow, goal, executor, {
    signal: controller.signal, keepRejectedText: true,
    ...(concurrency !== undefined && { concurrency }), ...(maxRepairs !== undefined && { maxRepairs }),
    ...(maxModelCalls !== undefined && { maxModelCalls }), ...(maxTokens && { maxTokens }),
    ...(minutes !== undefined && { maxDurationMs: minutes * 60_000 }),
    ...(resume && { resume }), ...(values['rerun-from'] && { rerunFrom: values['rerun-from'] }), toolDenials,
    ...(review && { reviewer: review.reviewer }),
    ...(!demo && !values['no-preflight'] && { preflight: { env: process.env, hostSearch: false, ...(review && { reviewCalls: review.reviewCalls }) } }), answers: Object.fromEntries(pairs(values.answer, '--answer')), toolApprovals,
    approvedGates: pairs(values['approve-gate']?.map(g => `${g}=1`), '--approve-gate').map(([id]) => id),
    acceptedReviews: pairs(values.accept?.map(g => `${g}=1`), '--accept').map(([id]) => id),
    ...(values['partial-input']?.length && { partialInput: values['partial-input'] }),
    onEvent: e => { if (e.stepId && /^step\.(start|repair|repeated|partial|attention|failed|skipped|reused|done)$/.test(e.type)) console.error(`[${e.type.slice(5)}] ${e.stepId}${e.detail ? ` · ${e.detail}` : ''}`); },
  });

  // GitBook 17.7 / 19.6: secrets never reach logs or records, in a debug run either.
  const redact = (text: string) => redactSecrets(text, process.env);
  const out = saveAgentReport(report, values.out, redact);
  for (const w of report.preflight ?? []) console.error(`[주의] ${w.message}`);
  console.log('\n' + redact(formatReport(report)));
  console.log(`\n보고서: ${out}`);
  if (report.outcome !== 'completed' && report.outcome !== 'cancelled') {
    // The command to continue: this run's limits and review setting, raised where the run stopped at one, plus the flags that answer it.
    const quote = (s: string) => /[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
    const kept: string[] = [];
    const keep = (flag: string, value: string | undefined, placeholder?: string) => { if (value !== undefined || placeholder) kept.push(flag, placeholder ?? quote(value!)); };
    keep('--concurrency', values.concurrency); keep('--max-repairs', values['max-repairs']);
    keep('--max-calls', values['max-calls'], report.limit?.kind === 'model_calls' ? '<늘린 값>' : undefined);
    keep('--max-minutes', values['max-minutes'], report.limit?.kind === 'time' ? '<늘린 값>' : undefined);
    if (values['no-llm-review']) kept.push('--no-llm-review'); else if (values['llm-review']) kept.push('--llm-review');
    keep('--review-scope', values['review-scope']); keep('--review-calls', values['review-calls']);
    for (const id of values['partial-input'] ?? []) kept.push('--partial-input', id);
    const command = [`npm.cmd run workflow:agent${demo ? ':demo' : ''} --`, '--definition', quote(values.definition ?? file), '--resume', quote(out), ...kept, ...resumeFlags(report)];
    console.log(redact(`이어서 실행(따옴표 안의 값을 채우세요):\n${command.join(' ')}`));
  }
  process.exitCode = exitCodeOf(report);
} catch (e) {
  if (!printArgError(e)) {
    console.error(e instanceof AgentError ? e.message : '실행하지 못했습니다. 설정·입력 파일·저장 권한을 확인하세요.');
    process.exitCode = 1;
  }
}
