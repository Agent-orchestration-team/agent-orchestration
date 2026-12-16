export interface TokenUsage { input_tokens: number; output_tokens: number; total_tokens: number }
export type UsageObserver = (value: TokenUsage | null) => void;
/**
 * 'chat-gemini': Chat Completions usage from Gemini through FactChat. Its reasoning tokens come only in
 * usage.completion_tokens_details.reasoning_tokens, outside completion_tokens and total_tokens (probe 2026-12-12: completion 263,
 * reasoning 2,792, total = prompt + completion). They are added to output and total, as reasoning is charged at the output rate.
 * Plain 'chat' keeps the OpenAI meaning, where reasoning_tokens is already a part of completion_tokens.
 * 'gemini': Gemini API usageMetadata. thoughtsTokenCount is reported apart from candidatesTokenCount, is included in
 * totalTokenCount, and is billed as output (Gemini API docs, checked 2026-12-15), so it is added to output.
 */
export type UsageFormat = 'responses' | 'gemini' | 'chat' | 'chat-gemini';

export function readUsage(data: Record<string, unknown>, format: UsageFormat): TokenUsage | null {
  const raw = format === 'gemini' ? data.usageMetadata : data.usage;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const chat = format === 'chat' || format === 'chat-gemini';
  const input = chat ? value.prompt_tokens : format === 'gemini' ? value.promptTokenCount : value.input_tokens;
  const output = chat ? value.completion_tokens : format === 'gemini' ? value.candidatesTokenCount : value.output_tokens;
  const total = format === 'gemini' ? value.totalTokenCount : value.total_tokens;
  const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
  if (!(count(input) && count(output) && count(total))) return null;
  if (format === 'gemini') {
    const thoughts = value.thoughtsTokenCount;
    if (!count(thoughts) || thoughts === 0) return {input_tokens: input, output_tokens: output, total_tokens: total};
    // The total already holds the thoughts; it is raised only if a response ever leaves them out.
    return {input_tokens: input, output_tokens: output + thoughts, total_tokens: Math.max(total, input + output + thoughts)};
  }
  const details = value.completion_tokens_details, reasoning = details && typeof details === 'object' ? (details as Record<string, unknown>).reasoning_tokens : undefined;
  // Added only when the total leaves them out, so a gateway that starts counting them is not charged twice.
  if (format === 'chat-gemini' && count(reasoning) && total < input + output + reasoning)
    return {input_tokens: input, output_tokens: output + reasoning, total_tokens: total + reasoning};
  return {input_tokens: input, output_tokens: output, total_tokens: total};
}
