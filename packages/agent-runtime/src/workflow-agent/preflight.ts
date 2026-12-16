import type { Workflow } from '../workflow/schema.js';
import { backend, resolveSettings } from '../providers/config.js';
import { hostTools } from '../workflow/work-step-executor.js';
import { levelsOf } from './graph.js';
import { searchConfig } from '../workflow/web-search.js';

/** GitBook 12.6: an Error blocks the run, a Warning runs but tells the user about quality, cost or stability. */
export interface PreflightIssue {
  severity: 'error' | 'warning';
  code: 'PROVIDER_UNAVAILABLE' | 'TOOL_NOT_ALLOWED' | 'BUDGET_TOO_SMALL' | 'APPROVAL_EXPECTED' | 'GATE_PAUSES' | 'WIDE_FANOUT' | 'LIMIT_TIGHT' | 'TOOLS_MISSING' | 'SEARCH_PROVIDER' | 'SEARCH_WITH_TOOLS';
  stepId?: string; message: string;
}
export interface PreflightOptions {
  env?: NodeJS.ProcessEnv; allowedTools?: readonly string[];
  concurrency?: number; maxModelCalls?: number;
  /** Model calls a model reviewer will make at least once (one per reviewed step). Added to the budget check. */
  reviewCalls?: number;
  /**
   * Whether the host wires its own search gateway for web_search (the IPC service does). false for the CLIs: there,
   * without the providers' built-in search, a web_search step fails with TOOL_UNAVAILABLE before its first call instead of
   * asking for approval (hub check, 2026-12-16). Default true, the earlier behaviour.
   */
  hostSearch?: boolean;
}

/** Instructions that need facts from outside the given inputs. Used only to warn, never to block. */
/** "찾아" is not here on purpose: "자료에서 가격을 찾아 정리한다" finds a value in the given material and needs no tool. */
const RESEARCH_PROMPT = /조사|검색|최신|시세|가격을?\s*(확인|알아)|웹/u;
/** Generated prompts end with "작업 전체에 적용되는 가정", which restates the plan's assumptions (for example that search is off). That part is not an instruction. */
const ASSUMPTIONS = /\n+작업 전체에 적용되는 가정/u;
/** An instruction that says search is not wanted ("외부 검색이 꺼져 있어", "검색 없이") is not a request to search. */
const SEARCH_OFF = /(검색|웹)[^.\n]{0,15}(꺼져|끄고|없이|하지 않|쓰지 않|사용하지|금지|제외)|(외부|웹)\s*검색\s*(없이|제외)/u;
/** A step that reads earlier results is told to search only when it says so directly ("최신 … 찾", "웹에서", "검색해"); "조사 결과" names what came in. */
const FRESH_SEARCH = /최신[^.\n]{0,20}(찾|검색|확인|조회)|웹에서|웹\s?검색|인터넷|검색(해|하|으로|을 통해)/u;
/** The step's own task: purpose and instructions, before the completion criteria and the restated user conditions of other steps. */
const OWN_TASK = /\n+(완료 기준|반영할 사용자 조건|작업 전체 목표|이 단계가 직접 다루지 않는)/u;
function asksForResearch(prompt: string, readsEarlierSteps = false): boolean {
  const instruction = prompt.split(ASSUMPTIONS)[0] ?? prompt;
  if (SEARCH_OFF.test(instruction)) return false;
  if (!readsEarlierSteps) return RESEARCH_PROMPT.test(instruction);
  return FRESH_SEARCH.test(instruction.split(OWN_TASK)[0] ?? instruction);
}

/** Checks that need no model call: provider settings, tool permission, budget, and what will make the run stop for the user. */
export function preflightWorkflow(workflow: Workflow, options: PreflightOptions = {}): PreflightIssue[] {
  const env = options.env ?? process.env;
  const allowed = new Set<string>(options.allowedTools ?? hostTools({ env }));
  const concurrency = options.concurrency ?? 1;
  const issues: PreflightIssue[] = [];
  for (const step of workflow.steps) {
    try { resolveSettings(step.provider, env, step.workStep?.model); }
    catch { issues.push({ severity: 'error', code: 'PROVIDER_UNAVAILABLE', stepId: step.id, message: `단계 ${step.id}: ${step.provider} 설정(모델 ID·API 키)을 확인하세요.` }); }
    const tools = step.workStep?.tools;
    if (Array.isArray(tools)) for (const tool of tools) {
      if (!allowed.has(tool)) issues.push({ severity: 'error', code: 'TOOL_NOT_ALLOWED', stepId: step.id, message: `단계 ${step.id}: 도구 ${tool}은(는) 이 환경에서 허용되지 않았습니다.` });
      // The providers' own search runs with policy allow: nobody will be asked.
      else if (tool === 'web_search' && !searchConfig(env)) issues.push(options.hostSearch === false
        ? { severity: 'error', code: 'SEARCH_PROVIDER', stepId: step.id, message: `단계 ${step.id}: 웹 검색이 필요한데 모델 내장 검색이 꺼져 있고(AGENT_WEB_SEARCH=off) 이 실행에는 호스트 검색 연결도 없어, 단계가 시작하자마자 실패합니다. AGENT_WEB_SEARCH를 비워 내장 검색을 켜거나 검색 연결이 있는 앱에서 실행하세요.` }
        : { severity: 'warning', code: 'APPROVAL_EXPECTED', stepId: step.id, message: `단계 ${step.id}: web_search는 사용 전에 사용자 승인을 요청합니다.` });
      // FactChat passes only Gemini's search: a search step on another provider would stop with TOOL_UNAVAILABLE.
      else if (tool === 'web_search' && !searchConfig(env)!.providers.includes(step.provider))
        issues.push({ severity: 'error', code: 'SEARCH_PROVIDER', stepId: step.id, message: searchConfig(env)!.providers.length
          ? `단계 ${step.id}: 웹 검색이 필요한데 ${step.provider} 모델이 맡았습니다. 이 연결에서 검색할 수 있는 공급자는 ${searchConfig(env)!.providers.join(', ')}입니다. 모델 선정(--select-models)을 켜면 Gemini가 배정됩니다.`
          : `단계 ${step.id}: 웹 검색이 필요한데 이 연결(Open AI Service Hub)은 단계 요청에서 검색을 하지 않습니다. 검색 단계는 직접 연결이나 FactChat으로 실행하세요.` });
    }
    // FactChat rejects Gemini's search sent together with function tools (400): the step would stop at its first call.
    const search = searchConfig(env);
    if (Array.isArray(tools) && tools.includes('web_search') && tools.some(t => t !== 'web_search') && search?.providers.includes(step.provider) && backend(env) === 'factchat')
      issues.push({ severity: 'error', code: 'SEARCH_WITH_TOOLS', stepId: step.id, message: `단계 ${step.id}: 학교 게이트웨이(FactChat)는 웹 검색과 다른 도구(${tools.filter(t => t !== 'web_search').join(', ')})를 한 요청에 함께 보내지 못합니다. 이 단계의 도구를 web_search 하나로 줄이거나, 다른 도구가 필요한 일은 별도 단계로 나누세요.` });
    if (Array.isArray(tools) && tools.length === 0 && asksForResearch(step.workStep?.prompt ?? '', (step.workStep?.bindings ?? []).some(b => b.from === 'step')))
      issues.push({ severity: 'warning', code: 'TOOLS_MISSING', stepId: step.id, message: `단계 ${step.id}: 조사·검색을 요구하는 지시인데 도구가 없어 모델이 아는 범위에서만 답합니다. 필요한 자료를 목표(입력)에 포함하거나, 검색이 켜진 상태(AGENT_WEB_SEARCH가 off가 아님)에서 계획을 새로 만들어 조사 단계에 web_search가 붙게 하세요.` });
    if (step.reviewBefore) issues.push({ severity: 'warning', code: 'GATE_PAUSES', stepId: step.id, message: `단계 ${step.id}: 시작 전에 사용자 확인을 기다립니다.` });
  }
  if (options.maxModelCalls !== undefined) {
    if (options.maxModelCalls < workflow.steps.length)
      issues.push({ severity: 'error', code: 'BUDGET_TOO_SMALL', message: `모델 호출 한도(${options.maxModelCalls}회)가 단계 수(${workflow.steps.length}개)보다 적어 끝까지 실행할 수 없습니다.` });
    else {
      const review = options.reviewCalls ?? 0;
      if (options.maxModelCalls < Math.max(workflow.steps.length * 2, workflow.steps.length + review))
        issues.push({ severity: 'warning', code: 'LIMIT_TIGHT', message: `모델 호출 한도(${options.maxModelCalls}회)가 빠듯합니다. 자동 보완${review ? `과 모델 검토(최소 ${review}회)` : ''}가 필요하면 한도에 닿을 수 있습니다.` });
    }
  }
  for (const level of levelsOf(workflow.steps)) if (level.length > concurrency)
    issues.push({ severity: 'warning', code: 'WIDE_FANOUT', message: `함께 실행할 수 있는 단계 ${level.length}개(${level.join(', ')})가 동시 실행 한도(${concurrency})보다 많아 나누어 실행합니다.` });
  return issues;
}
