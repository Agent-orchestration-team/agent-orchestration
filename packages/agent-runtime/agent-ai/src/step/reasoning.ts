/**
 * Lower reasoning for steps that only move values (remaining task 5): a step that merges earlier tables into one and copies
 * every value and source unchanged needs little thought, yet gemini-4-neon spent 27 s and about 4,500 tokens merging the
 * comparison table in a live run. Such a step is sent with the provider's lowest common reasoning setting, 'low'
 * (OpenAI Responses reasoning.effort, Gemini thinkingConfig.thinkingLevel, Claude output_config.effort, FactChat
 * reasoning_effort; provider docs, checked 2026-12-15). Gemini 3 and 4 cannot turn reasoning off, so 'low' is the floor.
 *
 * Off unless AGENT_COPY_STEP_REASONING=low: no provider has been called with it yet, and a model that rejects the
 * setting would fail the step. Turn it on after the first live check.
 */
export type ReasoningLevel = 'low';

export function copyStepReasoning(env: NodeJS.ProcessEnv = process.env): ReasoningLevel | undefined {
  return env.AGENT_COPY_STEP_REASONING?.trim().toLowerCase() === 'low' ? 'low' : undefined;
}

const MERGE = /합치|합친|합쳐|병합|모아|모은다|하나의\s*(비교)?\s*표|정렬|merge|combine/i;
// Work beyond moving values: the step writes, judges or adds something of its own.
const OWN_WORK = /작성|분석|평가|요약|검토|추천|순위|점수|보고서|설명|판단|결론|write|analy|review|summar/i;
const COPY = /그대로\s*(옮|둔|유지|복사)|바꾸거나\s*요약하지\s*않|verbatim|unchanged/i;

/**
 * A step that only merges earlier results and copies their values: it reads at least one earlier result, its purpose
 * (the first line, or the "목적:" line the generator writes) is to merge, says nothing about writing or judging, and the
 * instruction says to copy values unchanged. Negated phrases later in the instruction ("추천 열을 추가하지 않는다") are not
 * read as own work, because only the purpose line is checked for that.
 */
export function isCopyOnlyStep(task: string, inputCount: number): boolean {
  if (inputCount < 1) return false;
  const lines = task.split('\n').map(l => l.trim()).filter(Boolean);
  const purpose = (lines.find(l => /^목적\s*:/.test(l)) ?? lines[0] ?? '').replace(/^목적\s*:\s*/, '');
  return MERGE.test(purpose) && !OWN_WORK.test(purpose) && COPY.test(task);
}
