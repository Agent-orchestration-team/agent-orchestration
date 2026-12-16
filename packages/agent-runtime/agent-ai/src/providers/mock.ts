import type { Transport } from './http.js';

/**
 * Mock Adapter: a transport that answers like each real provider, without a network or a key.
 * Use it in tests, demos and host integration work. It renders the wire format the adapter expects:
 * OpenAI Responses, Gemini generateContent, OpenAI-compatible chat (school gateway) or Anthropic Messages.
 */
export type MockWire = 'responses' | 'gemini' | 'chat' | 'anthropic';
export interface MockRequest { wire: MockWire; url: string; body: Record<string, any>; headers: Headers }
export type MockReply =
  | { text: string; usage?: { input: number; output: number } }
  | { toolCalls: { id: string; name: string; args: unknown }[]; usage?: { input: number; output: number } }
  | { status: number; retryAfter?: string }
  | { refusal: true };
export type MockScript = MockReply[] | ((request: MockRequest, index: number) => MockReply | Promise<MockReply>);

export function wireOf(url: string): MockWire {
  if (url.includes('api.anthropic.com')) return 'anthropic';
  if (url.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (url.includes('api.openai.com/v1/responses')) return 'responses';
  return 'chat';
}

function render(wire: MockWire, reply: Exclude<MockReply, { status: number }>): Record<string, unknown> {
  const u = 'usage' in reply && reply.usage ? reply.usage : { input: 1, output: 1 };
  const calls = 'toolCalls' in reply ? reply.toolCalls : [];
  const text = 'text' in reply ? reply.text : '';
  if (wire === 'anthropic') return {
    id: 'msg_mock', type: 'message', role: 'assistant', model: 'mock',
    stop_reason: 'refusal' in reply ? 'refusal' : calls.length ? 'tool_use' : 'end_turn', stop_sequence: null,
    content: [...(text ? [{ type: 'text', text }] : []), ...calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args }))],
    usage: { input_tokens: u.input, output_tokens: u.output },
  };
  if (wire === 'gemini') return {
    usageMetadata: { promptTokenCount: u.input, candidatesTokenCount: u.output, totalTokenCount: u.input + u.output },
    candidates: [{ finishReason: 'refusal' in reply ? 'SAFETY' : 'STOP', content: { role: 'model', parts: [
      ...(text ? [{ text }] : []), ...calls.map(c => ({ functionCall: { id: c.id, name: c.name, args: c.args } }))] } }],
  };
  if (wire === 'responses') return {
    status: 'refusal' in reply ? 'incomplete' : 'completed', usage: { input_tokens: u.input, output_tokens: u.output, total_tokens: u.input + u.output },
    output: [...(text ? [{ type: 'message', content: [{ type: 'output_text', text }] }] : []),
      ...calls.map(c => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) }))],
  };
  return {
    usage: { prompt_tokens: u.input, completion_tokens: u.output, total_tokens: u.input + u.output },
    choices: [{ finish_reason: calls.length ? 'tool_calls' : 'stop', message: { role: 'assistant',
      ...('refusal' in reply ? { refusal: '거절' } : { content: text }),
      ...(calls.length && { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }) } }],
  };
}

export function mockTransport(script: MockScript): Transport & { requests: MockRequest[] } {
  const requests: MockRequest[] = [];
  const transport = (async (input: Parameters<Transport>[0], init?: Parameters<Transport>[1]) => {
    init?.signal?.throwIfAborted();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const request: MockRequest = { wire: wireOf(url), url, body: init?.body ? JSON.parse(String(init.body)) : {}, headers: new Headers(init?.headers) };
    requests.push(request);
    const index = requests.length - 1;
    const reply = typeof script === 'function' ? await script(request, index) : script[index];
    if (!reply) throw new Error('mock script has no reply for request ' + (index + 1));
    if ('status' in reply) return new Response(JSON.stringify({ type: 'error', error: { type: 'mock_error', message: 'mock' } }), {
      status: reply.status, headers: { 'content-type': 'application/json', ...(reply.retryAfter && { 'retry-after': reply.retryAfter }) } });
    return Response.json(render(request.wire, reply));
  }) as Transport & { requests: MockRequest[] };
  transport.requests = requests;
  return transport;
}
