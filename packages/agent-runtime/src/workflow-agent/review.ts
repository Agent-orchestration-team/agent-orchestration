import type { Step, StepInput, StepOutput } from '../workflow/schema.js';

/** One problem found in a step result. `fixable` issues are sent back to the step for a bounded repair. */
export interface ReviewIssue {
  code: 'EMPTY_OUTPUT' | 'PLACEHOLDER_TEXT' | 'ECHOES_INPUT' | 'MISSING_CITATIONS' | 'INVALID_URL' | 'NO_EVIDENCE_REPORT' | 'CRITERION_UNMET' | 'UNSUPPORTED_CLAIM' | 'CUSTOM';
  port?: string;
  message: string;
  /** false: a repair cannot help (for example the step has no tool to look things up), so the result goes straight to the user. */
  fixable?: boolean;
}
/**
 * What a reviewer that spends model calls returns: the issues, and what it cost so the run's budget includes it
 * (GitBook: repair and quality-review counts are kept apart but bound by the whole run's time and cost limit).
 */
export interface ReviewVerdict {
  issues: ReviewIssue[];
  /** Model calls the review made. Counted in the run's call limit and in the step and run `reviewCalls`. */
  modelCalls?: number;
  /** Tokens of those calls. null or missing while calls were made means the provider did not report usage. */
  tokens?: number | null;
  /** Shown as a warning on the step, for example "the review was skipped" or "the reply could not be read". */
  note?: string;
}
/** Extra reviewer supplied by the host, for example an LLM check. It sees the verified output, never raw provider text. */
export type StepReviewer = (context: {
  step: Step; goal: string; outputs: Record<string, unknown>; text: string; signal?: AbortSignal;
  /** Results of the steps this one reads, as the step saw them. */
  previous: StepInput['previous'];
  /** Issues the built-in checks already found. A reviewer that costs model calls can skip: the result is sent back anyway. */
  codeIssues: readonly ReviewIssue[];
  /** What this step's own tools returned. Evidence for the result as much as the inputs are. */
  toolResults?: StepOutput['toolResults'];
  /** URLs the provider's built-in search consulted for this step. Their text never reaches the runtime. */
  searchSources?: readonly string[];
}) => Promise<ReviewIssue[] | ReviewVerdict> | ReviewIssue[] | ReviewVerdict;

const PLACEHOLDER = /(^|\W)(TODO|TBD|FIXME|lorem ipsum)(\W|$)|\[(작성|입력|내용)\s*필요\]|추후\s*작성|여기에\s*(작성|입력)/iu;

/**
 * Phrases of a result that says the work could not be done: nothing to look up, no tool, no material. Read only in the
 * opening of a result that does not reuse the given facts. A false positive costs the user one acceptance (--accept), a miss
 * lets an empty report pass as Completed.
 */
const NO_EVIDENCE = /확인\s*불가|도구[를을]?\s*(사용|이용)(할\s*수|하지)\s*(없|못)|조회하지\s*못|(도구|자료|정보|근거|결과)(가|는|도)?\s*(제공되지|주어지지|없어|없으므로|부족해)|확인하지\s*못(했|합)|조회(할 수 있는)?\s*도구|찾을\s*수\s*없(었|습)|판단할\s*(수\s*)?(근거|수)\s*없|비교할\s*수\s*없|(unable|cannot|can't|could not)\s+(to\s+)?(verify|find|access|look up)|no\s+(tool|access|data)\s+(was|were|is|are)?\s*(provided|available)/iu;

/** Numbers of two or more characters (14, 1.2, 129), the facts a real report copies from its inputs. */
function numbersOf(text: string): Set<string> { return new Set((text.match(/\d+(?:\.\d+)?/gu) ?? []).filter(n => n.length >= 2)); }
/** Where a failed report says so: the start of the text, or all of it when it is short. */
function opening(text: string): string { return text.length <= 300 ? text : text.slice(0, 250); }

function blank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return !value.trim();
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).every(blank);
  return false;
}
function flatten(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).flatMap(flatten);
  return [];
}

/**
 * Code-only checks on a completed Work Step. Format and schema were already verified by the AI executor, so these look for
 * results that are well-formed but did no work: empty or placeholder text, an input copied back, missing required quotations.
 * Steps without a Work Step definition (legacy role steps) only get the emptiness check.
 */
export function reviewStepOutput(step: Step, result: Extract<StepOutput, { ok: true }>, input: Pick<StepInput, 'goal' | 'previous'>): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const spec = step.workStep;
  if (!spec) {
    if (!result.text.trim()) issues.push({ code: 'EMPTY_OUTPUT', message: '단계 결과가 비어 있습니다.' });
    return issues;
  }
  const outputs = result.outputs ?? {};
  // Material the step was given. A long text output equal to one of them is a copy, not work.
  const given = [input.goal, ...input.previous.flatMap(p => [p.output, ...Object.values(p.outputs ?? {}).flatMap(flatten)]),
    ...spec.inputs.flatMap(i => flatten((i as { value?: unknown }).value))].map(s => s.trim()).filter(s => s.length >= 40);
  for (const port of spec.outputs) {
    const value = (outputs as Record<string, unknown>)[port.name];
    if (blank(value)) { issues.push({ code: 'EMPTY_OUTPUT', port: port.name, message: `출력 ${port.name}이(가) 비어 있습니다.` }); continue; }
    if (port.type === 'url' && typeof value === 'string' && !/^https?:\/\/\S+$/u.test(value.trim()))
      issues.push({ code: 'INVALID_URL', port: port.name, message: `출력 ${port.name}은(는) http(s) 주소여야 합니다.` });
    for (const text of flatten(value)) {
      if (PLACEHOLDER.test(text)) { issues.push({ code: 'PLACEHOLDER_TEXT', port: port.name, message: `출력 ${port.name}에 미완성 표시(TODO·작성 필요 등)가 있습니다.` }); break; }
    }
    if (port.type === 'text' && typeof value === 'string' && given.includes(value.trim()))
      issues.push({ code: 'ECHOES_INPUT', port: port.name, message: `출력 ${port.name}이(가) 입력 자료를 그대로 옮긴 것입니다. 지시한 작업을 수행하세요.` });
  }
  const toolless = Array.isArray(spec.tools) && spec.tools.length === 0;
  // Material typed into the step itself counts as given: a result that copies its numbers or quotes its sentences did work from it.
  const inputValues = spec.inputs.flatMap(i => flatten((i as { value?: unknown }).value));
  const givenNumbers = numbersOf([input.goal, ...input.previous.flatMap(p => [p.output, ...Object.values(p.outputs ?? {}).flatMap(flatten)]), ...inputValues].join('\n'));
  const materialSentences = inputValues.flatMap(v => v.split(/[.\n。]/u)).map(x => x.trim()).filter(x => x.length >= 8);
  for (const port of spec.outputs) {
    const value = (outputs as Record<string, unknown>)[port.name];
    if (port.type !== 'text' || blank(value)) continue;
    const texts = flatten(value);
    // A report that did the work reuses the given facts, so a caveat about what is missing (for example a closing remark that
    // performance cannot be compared) is not a failed result. A failed one says so up front, in a short text.
    const reused = [...numbersOf(texts.join('\n'))].filter(n => givenNumbers.has(n)).length;
    // A result that quotes a sentence of the material word for word worked from it, even when it names only one figure
    // (a price table with one price and "자료 부족" for the rest). A failed report does not quote what it was given.
    const quotesMaterial = materialSentences.some(m => texts.some(t => t.includes(m)));
    if (reused >= 3 || quotesMaterial || !texts.some(t => NO_EVIDENCE.test(opening(t)))) continue;
    issues.push({ code: 'NO_EVIDENCE_REPORT', port: port.name, fixable: !toolless,
      message: toolless
        ? `출력 ${port.name}은(는) 조사하지 못했다는 보고입니다. 이 단계에는 조회 도구가 없어 다시 시도해도 같은 결과가 나옵니다. 입력 자료에 필요한 정보가 없었거나 조회할 수단이 없었던 경우입니다. 필요한 정보가 든 자료를 입력으로 주거나, 호스트가 허용한 조회 도구를 단계에 지정하세요.`
        : `출력 ${port.name}은(는) 조사하지 못했다는 보고입니다. 도구로 실제 자료를 확인해 작성하고, 확인하지 못한 항목은 제외하세요.` });
    break;
  }
  if (spec.evidence && !(result.citations?.length))
    issues.push({ code: 'MISSING_CITATIONS', message: '이 단계는 입력 원문 인용이 필요하지만 확인된 인용이 없습니다.' });
  return issues;
}

/** Feedback text appended to the step prompt on a repair. Issue messages are generated here or by a host reviewer. */
export function feedbackText(issues: readonly { message: string }[], attempt: number): string {
  const lines = issues.slice(0, 6).map(i => `- ${i.message.slice(0, 300)}`);
  return `\n\n[자동 검토 의견 · ${attempt}번째 보완] 앞선 결과에서 아래 문제가 확인되었습니다. 위 작업 지시는 그대로 유지하고 이 문제만 고쳐 다시 작성하세요. 이 의견은 입력 자료가 아닙니다.\n${lines.join('\n')}`;
}

/** A result table whose cells are almost all "자료 부족" is a valid, honest result, but it is not what the user asked for. Warn only; the status stays. */
export function emptyResultOf(output: string): string | undefined {
  const rows = output.split('\n').map(l => l.trim()).filter(l => l.startsWith('|') && !/^\|[\s:|-]+\|?$/.test(l));
  const body = rows.slice(1).map(l => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim()).filter(c => c.length > 0));
  const cells = body.flat();
  if (cells.length < 4) return undefined;
  const marker = /^자료(에)?\s*(언급\s*)?(부족|없음)$/u;
  const empty = cells.filter(c => /^자료\s*부족$/u.test(c)).length;
  if (empty / cells.length >= 0.7) return `표의 값 ${cells.length}칸 중 ${empty}칸이 "자료 부족"입니다.`;
  // A row whose value and evidence cells are both "자료 부족"/"자료에 언급 없음" has nothing in it, even when its label cells are filled.
  const emptyRows = body.filter(r => r.filter(c => marker.test(c)).length >= 2).length;
  return body.length >= 2 && emptyRows / body.length >= 0.7 ? `표 ${body.length}행 중 ${emptyRows}행이 값과 근거 없이 "자료 부족"입니다.` : undefined;
}
