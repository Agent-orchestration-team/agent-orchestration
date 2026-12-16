import { parseArgs } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { generateWorkflow, type GenerationRecord } from '../generator/generate.js';
import { createGenerationProvider, GenerationError } from '../generator/provider.js';
import { GeneratorRequestSchema, type GeneratorRequest } from '../generator/schema.js';
import { DEMO_REQUEST, demoProvider } from '../generator/demo.js';
import { latestGuidance } from '../generator/pattern.js';
import { loadGuidance } from '../guidance/load.js';
import { atomicWrite } from '../execution/store.js';
import { redactSecrets } from '../execution/report.js';
import { backend, providerId } from '../providers/config.js';
import { openMemoryTool } from '../memory/db-path.js';
import { AgentError } from '../types.js';
import { hostTools } from './work-step-executor.js';
import { searchConfig, WEB_SEARCH_TOOL } from './web-search.js';
import { goalOf, prepareRun } from './request.js';
import { runWorkflow } from './runner.js';
import { assertWorkflowConfig, workflowExecutor } from './executors.js';
import { SqliteWorkflowStore } from './sqlite-store.js';
import { printRun } from './print-run.js';
import { budgetedExecutor, costText, loadPricing, runCost, tokenLimit } from './cost.js';
import { printArgError } from 'agent-ai-execution/cli-args.js';
import { materialDeclarations } from './proposal.js';
import { checkDesign, formatDesign } from '../workflow-agent/design-check.js';
import { defaultProfiles, formatRecommendation, formatSelection, parsePriority, parseProfiles, recommendModels, selectModels, type ModelProfile } from '../workflow-agent/model-select.js';
import { referenceProfiles } from '../workflow-agent/model-profiles-reference.js';
import { applyMeasurements } from '../workflow-agent/model-poc.js';
import { connectedProfiles } from '../workflow-agent/model-connect.js';
import { agentSettings, printAgentResult, REVIEW_DEFAULT_NOTICE, runRequestWithAgent } from '../workflow-agent/request-run.js';
import { exitCodeOf } from '../workflow-agent/report-file.js';
// 이 개발용 CLI에서는 추적 서비스로 원문을 전송하지 않습니다.
for (const key of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[key] = '';

const HELP = `자연어 요청 → 계획 생성 → 실행 workflow 변환 → 실행을 한 번에 합니다.

npm.cmd run request -- --request "요청 문장" [--file 입력이름=자료.txt] [--value 입력이름=값]
npm.cmd run request -- --resume .local/generations/ID/record.json --answer "확인 질문 답변"
npm.cmd run request -- --plan .local/generations/ID/record.json --file 입력이름=자료.txt   (저장된 계획 재사용, 생성 크레딧 없음)
npm.cmd run request -- --demo   (API 호출 없이 전체 흐름 확인)

옵션
  --plan-only        계획과 workflow.json까지만 만들고 실행하지 않습니다.
  --provider, --model  실행 단계 모델. 기본값은 .env의 WORKFLOW_PROVIDER, WORKFLOW_MODEL.
  --select-models    단계가 필요로 하는 능력(검색·조사·코딩·글 작성·분석·정리·검토)에 강한 모델을 자동으로 고릅니다(--model과 함께 쓸 수 없음). 선택 이유를 출력하고 workflow.json에 기록합니다.
                     --model-mode 성능중심|혼합형|비용중심(performance|balanced|cost, 기본 혼합형. 성능중심: 비용 무관 점수 1등, 혼합형: 1등과 허용폭 이내 중 가장 쌈, 비용중심: 가장 쌈. --model-priority도 같은 뜻), --model-profiles 파일.json(모델별 강점·비용·속도, 도구 지원 여부)
                     프로필을 안 주면 .env의 후보 모델(MODEL_CANDIDATES와 *_MODEL)을 씁니다. 연결 확인은 npm.cmd run models:check. --model-profiles reference 는 참고 프로필 18종 전체입니다. --model-measurements report.json 은 poc:models 실측(토큰·통과율)을 반영합니다(능력별 기준과 한계는 docs/workflow-agent.md).
  --recommend-models 비기너용: 단계마다 가장 어울리는 모델과 이유, 다른 후보를 보여 줍니다. 워크플로우는 바꾸지 않습니다(--model과 함께 쓸 수 없음).
                     --model-profiles, --model-priority를 같이 쓸 수 있고, --recommend-out 파일.json 으로 앱이 읽을 JSON을 저장합니다.
  --no-search        계획에서 외부 검색을 쓰지 않게 합니다.
  --pattern ID       Guidance 패턴 (예: decision-tradeoffs).
  --parallel         서로 결과를 쓰지 않는 단계를 나란히 두는 계획(Fan-out/Fan-in)을 허용합니다.
  --no-agent         --select-models 실행도 이전의 순차 실행기로 돌립니다(기본은 수행 에이전트).
  --agent            실행을 수행 에이전트에 맡깁니다(--select-models면 기본). 독립 단계 병렬 실행, 결과 검토와 자동 보완, 한도, 이어서 실행(--resume)을 씁니다.
                     --concurrency N(1~4) --max-repairs N(0~3) --max-calls N --max-minutes N 은 --agent와 함께 씁니다.
                     실행(live)은 기본으로 마지막 단계의 결과를 모델로 한 번 더 검토합니다(--no-llm-review로 끔, --review-scope final|all|단계ID,… --review-calls N). 검토 호출도 --max-calls에 포함됩니다. 데모(--demo)는 기본으로 검토하지 않습니다.
                     --partial-input 단계ID 로 앞 단계가 실패해도 확보한 결과로 계속합니다. --fail-step 단계ID 는 그 단계를 일부러 실패시킵니다(복구 시험용, 모델 호출 없음).
                     멈추면 보고서 경로와 이어서 실행할 명령을 알려 줍니다(npm.cmd run workflow:agent -- --resume ...).
계획 생성과 실행은 실제 API를 호출합니다.`;

const MAX_FILE = 2_000_000;
async function jsonFile(path: string): Promise<unknown> {
  if ((await stat(path)).size > MAX_FILE) throw new AgentError('JSON 파일은 2MB 이하여야 합니다.');
  return JSON.parse(await readFile(path, 'utf8'));
}
function pairs(list: string[] | undefined, flag: string): [string, string][] {
  return (list ?? []).map(pair => {
    const at = pair.indexOf('=');
    if (at < 1) throw new AgentError(`${flag}는 입력이름=${flag === '--file' ? '경로' : '값'} 형식입니다.`);
    return [pair.slice(0, at), pair.slice(at + 1)];
  });
}
const quote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;

async function main() {
  const { values: v } = parseArgs({ options: {
    request: { type: 'string' }, resume: { type: 'string' }, answer: { type: 'string' }, plan: { type: 'string' }, demo: { type: 'boolean' },
    value: { type: 'string', multiple: true }, file: { type: 'string', multiple: true },
    provider: { type: 'string' }, model: { type: 'string' }, 'plan-only': { type: 'boolean' }, 'no-search': { type: 'boolean' },
    pattern: { type: 'string' }, parallel: { type: 'boolean' }, dir: { type: 'string' }, help: { type: 'boolean' },
    'select-models': { type: 'boolean' }, 'model-priority': { type: 'string' }, 'model-mode': { type: 'string' }, 'model-profiles': { type: 'string' },
    'recommend-models': { type: 'boolean' }, 'recommend-out': { type: 'string' }, 'model-measurements': { type: 'string' },
    agent: { type: 'boolean' }, 'no-agent': { type: 'boolean' }, concurrency: { type: 'string' }, 'max-repairs': { type: 'string' }, 'max-calls': { type: 'string' }, 'max-minutes': { type: 'string' },
    'llm-review': { type: 'boolean' }, 'no-llm-review': { type: 'boolean' }, 'review-scope': { type: 'string' }, 'review-calls': { type: 'string' },
    'partial-input': { type: 'string', multiple: true }, 'fail-step': { type: 'string', multiple: true },
  }, strict: true, allowPositionals: false });
  if (v.help) { console.log(HELP); return; }
  const sources = [v.request, v.resume, v.plan, v.demo || undefined].filter(x => x !== undefined).length;
  if (sources !== 1) throw new AgentError('--request, --resume, --plan, --demo 중 하나를 지정하세요. --help로 사용법을 볼 수 있습니다.');
  if ((v.answer !== undefined) !== (v.resume !== undefined)) throw new AgentError('--resume과 --answer는 함께 사용하세요.');
  if (v.agent && v['no-agent']) throw new AgentError('--agent와 --no-agent는 함께 쓸 수 없습니다.');
  // Auto model selection runs through the agent by default, so a step that returns a malformed answer is repaired instead of
  // ending the run (live finding: final-review INVALID_OUTPUT with no retry). --no-agent keeps the plain sequential runner.
  const useAgent = !!v.agent || (!!v['select-models'] && !v['no-agent']);
  if (!useAgent && [v.concurrency, v['max-repairs'], v['max-calls'], v['max-minutes'], v['llm-review'], v['no-llm-review'], v['review-scope'], v['review-calls'], v['partial-input'], v['fail-step']].some(x => x !== undefined))
    throw new AgentError('--concurrency, --max-repairs, --max-calls, --max-minutes, --llm-review, --no-llm-review, --review-scope, --review-calls, --partial-input, --fail-step은 --agent와 함께 쓰세요.');
  if (!v['select-models'] && !v['recommend-models'] && (v['model-priority'] !== undefined || v['model-mode'] !== undefined || v['model-profiles'] !== undefined || v['model-measurements'] !== undefined)) throw new AgentError('--model-mode(--model-priority), --model-profiles, --model-measurements는 --select-models 또는 --recommend-models와 함께 쓸 수 있습니다.');
  // The selector picks from the 18 commercial reference models (scores and prices); none of them exists on the Hub.
  if ((v['select-models'] || v['recommend-models']) && backend(process.env) === 'hub')
    throw new AgentError('AI_BACKEND=hub에서는 모델 선정(--select-models/--recommend-models)을 쓰지 않습니다. 단계 모델은 .env의 HUB_MODEL로 정하거나 --model로 지정하고, 수행 에이전트는 --agent로 켜세요.');
  if ((v['select-models'] || v['recommend-models']) && v.model !== undefined) throw new AgentError('--model과 --select-models/--recommend-models는 함께 쓸 수 없습니다. 모델을 직접 정하려면 --model만, 자동 선택이나 추천은 --model 없이 쓰세요.');
  if (v['recommend-out'] !== undefined && !v['recommend-models']) throw new AgentError('--recommend-out은 --recommend-models와 함께 쓸 수 있습니다.');
  const modeArg = v['model-mode'] ?? v['model-priority'];
  if (v['model-mode'] !== undefined && v['model-priority'] !== undefined) throw new AgentError('--model-mode와 --model-priority는 같은 뜻이라 하나만 쓰세요.');
  const modelMode = modeArg === undefined ? undefined : parsePriority(modeArg);
  if (modeArg !== undefined && !modelMode) throw new AgentError('--model-mode는 성능중심(performance), 혼합형(balanced), 비용중심(cost) 중 하나입니다(speed도 가능).');
  await loadGuidance();
  if (v.pattern !== undefined && (v.request === undefined || !latestGuidance(v.pattern))) throw new AgentError('--pattern은 --request와 함께, 등록된 패턴 ID로 지정하세요.');
  if ((v.plan || v.resume) && v['no-search']) throw new AgentError('--no-search는 새 요청(--request)에서만 쓸 수 있습니다.');
  if ((v.plan || v.resume) && v.parallel) throw new AgentError('--parallel은 새 요청(--request)에서만 쓸 수 있습니다.');

  const env = { ...process.env }, redact = (s: string) => redactSecrets(s, env);
  const values: Record<string, string> = {}, files: { port: string; name: string; length: number; kind: 'file' | 'value' }[] = [];
  for (const [port, value] of pairs(v.value, '--value')) {
    if (values[port] !== undefined) throw new AgentError(`${port}에 값을 두 번 지정했습니다.`);
    values[port] = value;
    files.push({ port, name: `${port} (직접 입력한 값)`, length: value.length, kind: 'value' });
  }
  for (const [port, path] of pairs(v.file, '--file')) {
    if (values[port] !== undefined) throw new AgentError(`${port}에 값을 두 번 지정했습니다.`);
    if ((await stat(path)).size > MAX_FILE) throw new AgentError(`${path}: 파일은 2MB 이하여야 합니다.`);
    values[port] = await readFile(path, 'utf8');
    files.push({ port, name: basename(path), length: values[port]!.length, kind: 'file' });
  }
  // A material id is an ASCII identifier, so a Korean input name becomes material_N. The values follow that name.
  const declared = materialDeclarations(files);
  // Only for a new request. A saved plan keeps its own input names, which the user names directly.
  if (v.request !== undefined) for (const [i, d] of declared.entries()) { const port = files[i]!.port; if (d.id !== port) { values[d.id] = values[port]!; delete values[port]; } }
  const mode = v.demo ? 'demo' : 'live';
  const base = resolve(v.dir ?? '.local/generations');
  const controller = new AbortController(), interrupt = () => controller.abort();
  process.on('SIGINT', interrupt);
  let store: SqliteWorkflowStore | undefined, memoryTool: ReturnType<typeof openMemoryTool> | undefined;
  try {
    // 1. Plan: generate a new one, answer its questions, or reuse a saved one.
    let record: GenerationRecord, recordPath: string;
    if (v.plan) {
      recordPath = resolve(v.plan);
      record = await jsonFile(recordPath) as GenerationRecord;
      if (record?.outcome !== 'draft') throw new AgentError('저장된 계획이 실행 가능한 초안이 아닙니다. 질문 상태라면 --resume과 --answer로 먼저 답하세요.');
      console.log(`[PLAN] 저장된 계획을 사용합니다. 생성 API 호출 없음: ${recordPath}`);
    } else {
      let raw: unknown;
      if (v.demo) raw = DEMO_REQUEST;
      else if (v.resume) {
        const old = z.object({ request: GeneratorRequestSchema, outcome: z.literal('needs_clarification'), response: z.object({ questions: z.array(z.string().min(1)).min(1).max(3) }) })
          .parse(await jsonFile(v.resume));
        raw = { ...old.request, clarifications: [...old.request.clarifications, { questions: old.response.questions, answer: v.answer }] };
      } else raw = {
        request: v.request, execution_input_mode: 'request',
        materials: declared,
        // A configured search provider is offered to the generator as the registered web_search tool.
        ...(!v.demo && !v['no-search'] && searchConfig(env) && { tools: [WEB_SEARCH_TOOL] }),
        ...(v.pattern && { pattern: { id: v.pattern, version: latestGuidance(v.pattern)!.version } }),
      };
      const request: GeneratorRequest = GeneratorRequestSchema.parse(raw);
      if (v['no-search']) request.policies.allow_external_search = false;
      if (v.parallel) request.topology = 'dag';
      if (!v.demo && !v.resume && request.policies.allow_external_search && !hostTools({ env }).includes('web_search'))
        console.log('[안내] 외부 검색이 허용된 계획으로 만들지만 이 환경에는 검색 도구(web_search)가 연결되어 있지 않습니다. 검색은 모델 공급자의 내장 검색으로 켜지며 AGENT_WEB_SEARCH=off이면 꺼집니다. 검색이 필요 없는 요청이거나 자료를 --value/--file로 줄 때는 --no-search를 함께 쓰세요.');
      const provider = v.demo ? demoProvider('valid') : createGenerationProvider(env);
      console.log(v.demo ? '[DEMO] API 호출 없이 고정 계획과 고정 단계 답변으로 전체 흐름을 확인합니다.'
        : `[PLAN] AI로 계획을 만듭니다.${provider.outputMode === 'prompt' ? ' (출력 형식: 프롬프트 지정 + 로컬 검증)' : ''}`);
      record = await generateWorkflow(request, provider, !v.demo && backend(env) !== 'direct' ? { maxOutputTokens: 16384 } : {}, controller.signal);
      recordPath = resolve(base, record.run_id, 'record.json');
      await atomicWrite(recordPath, redact(JSON.stringify(record, null, 2)));
      if (record.response) await atomicWrite(resolve(dirname(recordPath), 'response.json'), redact(JSON.stringify(record.response, null, 2)));
      console.log(`계획 생성: ${record.outcome} | 모델 호출 ${record.stats.model_calls}회 | 구조 보정 ${record.stats.repairs}회 | 토큰 ${record.stats.usage?.total_tokens ?? '알 수 없음'}`);
      if (record.outcome === 'failed') {
        console.error(`${record.error?.code}: ${record.error?.message}`);
        for (const e of record.validation?.errors ?? []) console.error(`  ${e.code}: ${e.message}`);
        console.log(`기록: ${recordPath}`); process.exitCode = 1; return;
      }
      if (record.outcome === 'needs_clarification') {
        console.log('\n실행 전에 확인이 필요합니다.');
        for (const [i, q] of record.response!.questions.entries()) console.log(`${i + 1}. ${q}`);
        console.log(`\n답한 뒤 이어서: npm.cmd run request -- --resume ${quote(recordPath)} --answer "답변"`); return;
      }
    }
    const wf = record.response!.workflow!;
    console.log(`\n계획: ${wf.name}`);
    for (const n of wf.nodes.filter(n => n.type === 'work_step')) console.log(`- ${n.id}: ${n.name}`);
    if (record.response!.intent.assumptions.length) console.log(`가정: ${record.response!.intent.assumptions.join(' / ')}`);

    // 2. Inputs and conversion.
    if (v.demo && !Object.keys(values).length) Object.assign(values, {
      proposals: '[데모 자료] 기획안 A: 일정 관리 앱. 기획안 B: 스터디 매칭 서비스. 기획안 C: 캡스톤 회고 도구.',
      requirements: record.request.confirmed_requirements.join(', '),
    });
    const provider = providerId(v.provider ?? (env.WORKFLOW_PROVIDER?.trim() || 'openai'));
    // Auto selection starts from steps that name no model; the selector then sets provider and model per step.
    const model = v['select-models'] || v['recommend-models'] ? undefined : v.model ?? (env.WORKFLOW_MODEL?.trim() || undefined);
    const prepared = prepareRun(record, { provider, ...(model && { model }), values });
    if (prepared.kind === 'needs_input') {
      console.log('\n이 계획은 실행 전에 자료가 더 필요합니다.');
      for (const n of prepared.needs) console.log(`- ${n.port}: ${n.description}`);
      console.log(`\n자료를 준비한 뒤 (계획 재사용, 생성 크레딧 없음):\nnpm.cmd run request -- --plan ${quote(recordPath)} ${prepared.needs.map(n => `--file ${n.port}=자료.txt`).join(' ')}`);
      return;
    }
    if (prepared.remapped) console.log(`입력 연결: ${prepared.remapped.from} → ${prepared.remapped.to} (계획의 입력 이름이 달라 하나뿐인 자료를 연결했습니다)`);
    const { conversion } = prepared;
    // Profiles: a file, the keyword "reference" (all 12 reference models), or by default the models the .env names as candidates.
    const loadProfiles = async (): Promise<ModelProfile[] | undefined> => {
      const base = await loadBaseProfiles();
      if (!v['model-measurements']) return base;
      // Our measured tokens (and pass rates, when big enough) from npm run poc:models. Without explicit profiles, the .env candidates.
      return applyMeasurements(base ?? referenceProfiles(), await jsonFile(v['model-measurements']));
    };
    const loadBaseProfiles = async (): Promise<ModelProfile[] | undefined> => {
      if (v['model-profiles'] === 'reference') return referenceProfiles();
      if (v['model-profiles']) return parseProfiles(await jsonFile(v['model-profiles']));
      const c = connectedProfiles(env);
      if (!c) return undefined;
      if (c.unplaced.length) console.log(`  [주의] MODEL_CANDIDATES의 ${c.unplaced.join(', ')}은(는) 참고 프로필에 없고 공급자도 없어 후보에서 뺐습니다. "공급자:모델ID"로 적으세요.`);
      if (c.unknownModels.length) console.log(`  [참고] ${c.unknownModels.join(', ')}은(는) 참고 프로필에 없어 강점을 미확인으로 처리합니다.`);
      return c.profiles;
    };
    let picked: ReturnType<typeof selectModels> | undefined;
    if (v['recommend-models']) {
      const profiles = await loadProfiles();
      const rec = recommendModels(conversion.workflow, { ...(profiles && { profiles }), suggestFrom: referenceProfiles(), ...(modelMode && { priority: modelMode }) }, env);
      console.log('\n' + formatRecommendation(rec));
      if (v['recommend-out']) { await atomicWrite(resolve(v['recommend-out']), JSON.stringify(rec, null, 2) + '\n'); console.log(`  추천 JSON: ${resolve(v['recommend-out'])}`); }
    }
    if (v['select-models']) {
      const profiles = await loadProfiles();
      picked = selectModels(conversion.workflow, { ...(profiles && { profiles }), ...(modelMode && { priority: modelMode }) }, env);
      conversion.workflow = picked.workflow;
      console.log('\n' + formatSelection(picked, profiles ?? defaultProfiles(env)));
      const fb = Object.entries(picked.fallbacks).map(([id, list]) => `${id}→${list[0]!.model}`);
      if (fb.length && useAgent) console.log(`  실패 시 대체 모델(공급자 오류 때 1회): ${fb.join(', ')}`);
    }
    const workflowPath = resolve(dirname(recordPath), 'workflow.json');
    await atomicWrite(workflowPath, JSON.stringify(conversion.workflow, null, 2) + '\n');
    const goal = goalOf(record.request);
    console.log(`\n실행 workflow: ${workflowPath}`);
    console.log(`단계 ${conversion.workflow.steps.length}개 · 실행 순서 ${conversion.levels.map(l => '[' + l.join(', ') + ']').join(' → ')}`);
    console.log(conversion.goalPort ? `요청 문장 → ${conversion.goalPort}` : '요청 문장은 단계 입력으로 쓰이지 않습니다.');
    const fixed = Object.keys(prepared.values);
    if (fixed.length) console.log(`제공한 자료: ${fixed.join(', ')}`);
    if (v['plan-only']) {
      console.log(`\n실행하지 않았습니다. 나중에 실행: npm.cmd run workflow -- --definition ${quote(workflowPath)} ${quote(goal.split('\n')[0]!)}`);
      return;
    }

    // 3. Run.
    if (!v.demo) assertWorkflowConfig(conversion.workflow, env);
    if (useAgent) {
      if (!v.agent) console.log('[안내] --select-models 실행은 자동 보완이 있는 수행 에이전트로 돌립니다. 이전 방식은 --no-agent.');
      console.log('\n' + formatDesign(checkDesign(conversion.workflow, { expectParallel: !!v.parallel })));
      if (!v.demo && v.agent && !v['llm-review'] && !v['no-llm-review']) console.log(REVIEW_DEFAULT_NOTICE);
      console.log(v.demo ? '\n[RUN] 데모 실행(수행 에이전트). 단계 답변은 고정 문구입니다.' : `\n[RUN] ${picked ? '단계별로 고른 모델' : `${provider}${model ? ` / ${model}` : ''}`}로 수행 에이전트가 실행합니다. 실제 API를 호출합니다.`);
      memoryTool = openMemoryTool(env);
      const result = await runRequestWithAgent({
        workflow: conversion.workflow, goal, outputs: conversion.outputs, env, demo: !!v.demo, workflowPath, redact, ...(picked && { fallbacks: picked.fallbacks }),
        executor: workflowExecutor(mode, { onDelta: ({ delta }) => process.stderr.write(delta), keepRejectedText: true, ...(memoryTool.memory && { memory: memoryTool.memory }) }),
        settings: agentSettings(v, { reviewByDefault: !v.demo && !!v.agent }), signal: controller.signal, onEvent: line => console.error(line),
      });
      printAgentResult(result);
      console.log(`계획 기록: ${recordPath}`);
      process.exitCode = exitCodeOf(result.report);
      return;
    }
    const dbPath = env.AGENT_RUNTIME_DB?.trim() || fileURLToPath(new URL('../../.local/agent-runtime.sqlite', import.meta.url));
    store = new SqliteWorkflowStore(resolve(dbPath));
    console.log(v.demo ? '\n[RUN] 데모 실행. 단계 답변은 고정 문구입니다.' : `\n[RUN] ${picked ? '단계별로 고른 모델' : `${provider}${model ? ` / ${model}` : ''}`}로 실행합니다. 실제 API를 호출합니다.`);
    memoryTool = openMemoryTool(env);
    const stepExecutor = workflowExecutor(mode, { onDelta: ({ delta }) => process.stderr.write(delta), ...(memoryTool.memory && { memory: memoryTool.memory }) });
    const limit = v.demo ? null : tokenLimit(env);
    const run = await runWorkflow(conversion.workflow, goal, limit ? budgetedExecutor(stepExecutor, limit) : stepExecutor,
      e => console.error(`[${e.status}] ${e.stepId}`), { store, mode, signal: controller.signal });
    printRun(run);
    for (const o of conversion.outputs) {
      const value = run.steps.find(s => s.id === o.stepId)?.outputs?.[o.outputPort];
      if (value !== undefined) console.log(`\n=== 최종 결과 (${o.stepId}.${o.outputPort}) ===\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`);
    }
    if (!v.demo) console.log(`\n--- 비용 (실행 단계) ---\n${costText(runCost(run, loadPricing(env)))}\n계획 생성 토큰: ${record.stats.usage?.total_tokens ?? '알 수 없음'}`);
    console.log(`\n계획 기록: ${recordPath}\n실행 저장 위치: ${resolve(dbPath)}`);
    process.exitCode = run.status === 'Cancelled' ? 130 : run.status === 'Failed' ? 1 : 0;
  } finally { process.off('SIGINT', interrupt); store?.close(); memoryTool?.close(); }
}

main().catch((e: unknown) => { if (printArgError(e)) return; 
  const err = e as NodeJS.ErrnoException;
  console.error(e instanceof AgentError ? e.message
    : e instanceof GenerationError ? `${e.code}: ${e.message}`
    : e instanceof z.ZodError ? '입력 형식 오류: ' + e.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')
    : err?.code === 'ENOENT' && err.path ? `파일을 찾을 수 없습니다: ${err.path}`
    : e instanceof SyntaxError ? 'JSON 파일 형식이 올바르지 않습니다.'
    : `요청 실행 중 오류가 발생했습니다.${err?.code ? ` (${err.code})` : ''}`);
  process.exitCode = 1;
});
