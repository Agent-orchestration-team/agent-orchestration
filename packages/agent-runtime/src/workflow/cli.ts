import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { runWorkflow, resumeWorkflow, rerunWorkflow, getRerunPlan, approveWorkflow, getApprovalPlan } from './runner.js';
import { WorkflowSchema, type StepExecutor } from './schema.js';
import { assertWorkflowConfig, workflowExecutor } from './executors.js';
import { SqliteWorkflowStore } from './sqlite-store.js';
import type { WorkflowRun } from './records.js';
import { printRun } from './print-run.js';
import { unchangedResults } from './reuse.js';
import { budgetedExecutor, costText, loadPricing, runCost, tokenLimit } from './cost.js';
import { openMemoryTool } from '../memory/db-path.js';
import { AgentError } from '../types.js';
// 이 개발용 CLI에서는 추적 서비스로 원문을 전송하지 않습니다.
for (const key of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[key] = '';

const args = process.argv.slice(2);
const demo = args[0] === '--demo';
if (demo) args.shift();
const withTools = args[0] === '--with-tools';
if (withTools) args.shift();
const withReview = args[0] === '--with-review';
if (withReview) args.shift();
const mode = demo ? 'demo' : 'live';
const memoryTool=openMemoryTool();
let executor:StepExecutor=workflowExecutor(mode,{onDelta:({delta})=>process.stderr.write(delta),...(memoryTool.memory && {memory:memoryTool.memory})});
const dbPath = process.env.AGENT_RUNTIME_DB?.trim() || fileURLToPath(new URL('../../.local/agent-runtime.sqlite', import.meta.url));
const controller = new AbortController();
const interrupt = () => controller.abort();
process.on('SIGINT', interrupt);
const signal = controller.signal;
let store: SqliteWorkflowStore | undefined;
try {
  if (!args.length) throw new AgentError('사용법: npm.cmd run workflow:demo -- "캡스톤 개발 계획 작성"');
  const limit = demo ? null : tokenLimit();
  if (limit) executor = budgetedExecutor(executor, limit);
  store = new SqliteWorkflowStore(resolve(dbPath));
  if (args[0] === '--list') {
    if (args.length > 2) throw new AgentError('사용법: npm.cmd run runs [-- 실행ID]');
    if (args[1]) {
      const saved = store.get(args[1]);
      if (!saved) throw new AgentError('실행 ID를 찾을 수 없습니다.');
      printRun(saved);
    } else {
      const runs = store.list();
      console.log('최근 실행 (최대 100개)');
      if (!runs.length) console.log('저장된 실행이 없습니다.');
      for (const r of runs) console.log(`${r.runId} | ${r.mode} | ${r.status} | ${r.updatedAt}${r.parentRunId ? ` | 원본 ${r.parentRunId}` : ''}`);
    }
  } else {
    if (demo) console.log('[DEMO] API 호출 없음. LangGraph와 SQLite는 실제 실행되며 단계별 답변은 고정 시나리오입니다.');
    const onEvent = (e: { stepId: string; status: string }) => console.error(`[${e.status}] ${e.stepId}`);
    let run: WorkflowRun;
    if (args[0] === '--approve') {
      const id = args[1], stepId = args[2];
      if (!id || !stepId || args.length !== 3) throw new AgentError('사용법: npm.cmd run approve:demo -- 실행ID 승인단계ID');
      const { source, index } = getApprovalPlan(id, stepId, store, mode);
      if (!demo) assertWorkflowConfig({ ...source.snapshot, steps: source.snapshot.steps.slice(index) }, process.env);
      run = await approveWorkflow(id, stepId, executor, onEvent, { store, mode, signal });
    } else if (args[0] === '--rerun') {
      const id = args[1], stepId = args[2], reuseUnchanged = args[3] === '--reuse-unchanged';
      if (!id || !stepId || args.length !== (reuseUnchanged ? 4 : 3)) throw new AgentError('사용법: npm.cmd run rerun:demo -- 실행ID 시작단계ID [--reuse-unchanged]');
      const { source, index } = getRerunPlan(id, stepId, store, mode);
      if (!demo) assertWorkflowConfig({ ...source.snapshot, steps: source.snapshot.steps.slice(index) }, process.env);
      console.log(`저장된 완료 단계 재사용: ${source.steps.slice(0, index).map(s => s.id).join(', ') || '없음'}`);
      console.log(`다시 실행할 단계: ${source.steps.slice(index).map(s => s.id).join(' → ')}`);
      if (reuseUnchanged) console.log('입력이 이전과 같은 뒤쪽 단계는 저장된 결과를 재사용합니다(모델 호출 없음).');
      const rerunExecutor = reuseUnchanged ? workflowExecutor(mode, { onDelta: ({ delta }) => process.stderr.write(delta),
        ...(memoryTool.memory && { memory: memoryTool.memory }), reuse: unchangedResults(source, stepId) }) : executor;
      const budgeted = reuseUnchanged && limit ? budgetedExecutor(rerunExecutor, limit) : rerunExecutor;
      run = await rerunWorkflow(id, stepId, budgeted, onEvent, { store, mode, signal });
      const reused = run.steps.filter(s => s.metadata?.reusedFrom && !source.steps.slice(0, index).some(p => p.id === s.id)).map(s => s.id);
      if (reuseUnchanged) console.log(`입력이 같아 재사용한 단계: ${reused.join(', ') || '없음'}`);
    } else if (args[0] === '--resume') {
      const id = args[1];
      if (!id || args.length > 3 || (args[2] && args[2] !== '--recover')) throw new AgentError('사용법: npm.cmd run resume:demo -- 실행ID [--recover]');
      const source = store.get(id);
      if (!source) throw new AgentError('실행 ID를 찾을 수 없습니다.');
      if (source.mode !== mode) throw new AgentError('저장된 실행과 demo/live 모드가 다릅니다. 같은 모드로 재개하세요.');
      if (source.status === 'Completed') throw new AgentError('이미 완료된 실행입니다. 재개할 단계가 없습니다.');
      if (source.status === 'Running' && args[2] !== '--recover') throw new AgentError('원래 프로세스를 종료한 뒤 --recover 옵션으로 재개하세요.');
      if (source.status === 'Running') console.log('[복구] 완료 저장 전 중단된 단계는 다시 요청합니다. 원래 프로세스가 종료되어 있어야 합니다.');
      const remaining = source.snapshot.steps.filter((_, i) => source.steps[i]!.status !== 'Completed');
      if (!demo && remaining.length) assertWorkflowConfig({ ...source.snapshot, steps: remaining }, process.env);
      console.log(`저장된 완료 단계 재사용: ${source.steps.filter(s => s.status === 'Completed').map(s => s.id).join(', ') || '없음'}`);
      run = await resumeWorkflow(id, executor, onEvent,
        { store, mode, signal, recoverInterrupted: args[2] === '--recover' });
    } else {
      let failAt: string | undefined;
      if (args[0] === '--fail-at') {
        if (!demo) throw new AgentError('--fail-at은 workflow:demo에서만 사용할 수 있습니다.');
        args.shift(); failAt = args.shift();
        if (!failAt) throw new AgentError('--fail-at 뒤에 실패시킬 단계 ID를 입력하세요.');
      }
      const custom = args[0]==='--definition';
      if (custom) args.shift();
      const file = custom ? args.shift() : undefined;
      if (custom && (!file || withTools || withReview)) throw new AgentError('--definition 뒤에 워크플로 JSON 파일을 지정하세요.');
      if (!args.length || args[0]!.startsWith('--')) throw new AgentError('목표와 옵션을 확인하세요.');
      const definition: unknown = JSON.parse(readFileSync(file ?? new URL(withReview ? '../../workflows/content-review.json' : withTools ? '../../workflows/content-tools.json' : '../../workflows/content.json', import.meta.url), 'utf8'));
      const parsed = WorkflowSchema.safeParse(definition);
      if (!parsed.success) throw new AgentError('workflows/content.json의 단계 정의를 확인하세요.');
      if (failAt && !parsed.data.steps.some(s => s.id === failAt)) throw new AgentError('실패시킬 단계 ID가 워크플로에 없습니다.');
      if (!demo) assertWorkflowConfig(parsed.data, process.env);
      const execute: StepExecutor = demo ? async input => input.step.id === failAt
        ? { ok: false, error: '[DEMO] 재개 확인을 위해 의도적으로 실패시켰습니다.' }
        : executor(input) : executor;
      run = await runWorkflow(parsed.data, args.join(' '), execute, onEvent, { store, mode, signal });
    }
    printRun(run);
    if (!demo) console.log(`\n--- 비용 ---\n${costText(runCost(run, loadPricing()))}`);
    console.log(`\n저장 위치: ${resolve(dbPath)}`);
    process.exitCode = run.status === 'Cancelled' ? 130 : run.status === 'Failed' ? 1 : 0;
  }
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  console.error(e instanceof AgentError ? e.message
    : err?.code === 'ENOENT' && err.path ? `파일을 찾을 수 없습니다: ${err.path}. 현재 폴더 기준 경로인지 확인하세요.`
    : err?.code === 'EACCES' || err?.code === 'EPERM' ? `파일 접근 권한이 없습니다: ${err.path ?? '정의 파일 또는 DB'}`
    : e instanceof SyntaxError ? '워크플로 정의 파일이 올바른 JSON이 아닙니다.'
    : `워크플로 실행/저장 중 오류가 발생했습니다. 정의 파일과 DB 경로·권한을 확인하세요.${err?.code ? ` (${err.code})` : ''}`);
  process.exitCode = 1;
} finally { process.off('SIGINT', interrupt); store?.close(); memoryTool.close(); }
