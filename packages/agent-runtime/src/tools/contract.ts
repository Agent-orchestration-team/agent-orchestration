import { z } from 'zod';

// Tool 계약과 등록 항목의 형식(보안·권한 설계 3.3). 필드 이름은 Rust와 주고받는 JSON 그대로 씁니다.
const Name = z.string().min(1);
const Risk = z.enum(['LOW', 'MEDIUM', 'HIGH']);

const ActionSchema = z.object({
  action: Name,
  /** 계획 요청 `tools[].capabilities`와 같은 값(`src/generator/schema.ts`). */
  capability: z.enum(['web_search', 'file_read', 'file_write', 'other']),
  base_risk: Risk,
  /** 모델에 보여 줄 설명과 인수 형식. 모델에 보여 줄 수 있는 동작에만 적습니다. */
  description: Name.optional(),
  parameters: z.looseObject({ type: z.literal('object') }).optional(),
}).strict();
const ToolSchema = z.object({
  /** 계획의 `required_tools`에 들어가는 ID라 형식이 같습니다. */
  tool_id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  /** none: 파일·네트워크·프로세스·Secret에 닿지 않아 Runtime이 직접 실행합니다. local: Gateway로만 갑니다. */
  effect: z.enum(['none', 'local']),
  actions: z.array(ActionSchema).min(1),
}).strict();
export const ToolRegistrySchema = z.array(ToolSchema).superRefine((tools, ctx) => {
  const unique = (values: string[]) => new Set(values).size === values.length;
  if (!unique(tools.map(t => t.tool_id))) ctx.addIssue({ code: 'custom', message: '도구 ID가 중복되었습니다.' });
  if (!unique(tools.flatMap(t => t.actions.map(a => a.action)))) ctx.addIssue({ code: 'custom', message: '동작 ID가 중복되었습니다.' });
  for (const t of tools) for (const a of t.actions) if (t.effect === 'none' && (!a.description || !a.parameters))
    ctx.addIssue({ code: 'custom', message: `${a.action}: Runtime이 실행하는 동작에는 설명과 인수 형식이 필요합니다.` });
});
export type RegisteredTool = z.infer<typeof ToolSchema>;
export type RegisteredAction = z.infer<typeof ActionSchema>;

export const PermissionContextSchema = z.object({
  host_request_id: Name, task_id: Name, run_id: Name, node_id: Name, attempt: z.number().int().min(1),
}).strict();
export type PermissionContext = z.infer<typeof PermissionContextSchema>;

export const ToolRequestSchema = z.object({
  request_id: z.uuid(),
  tool_id: Name,
  action: Name,
  arguments: z.json(),
  permission_context: PermissionContextSchema,
  execution_context: z.object({ call_id: Name, reason: z.string().max(400).optional() }).strict(),
}).strict();
export type ToolRequest = z.infer<typeof ToolRequestSchema>;

const ToolErrorCode = z.enum(['POLICY_DENIED', 'APPROVAL_REQUIRED', 'DENIED_BY_USER', 'OUT_OF_SCOPE', 'CONTEXT_MISMATCH',
  'STATE_CHANGED', 'INVALID_TOOL_INPUT', 'TOOL_FAILED', 'NOT_EXECUTED']);
const Common = {
  artifacts: z.array(z.object({ path: Name, bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict()),
  /** decision·reason_code의 null은 정책 판정을 거치지 않았다는 뜻입니다(계산 도구, 판정 전 오류). risk의 null은 등록되지 않은 동작입니다. */
  metadata: z.object({
    decision: z.enum(['ALLOW', 'ASK', 'DENY']).nullable(), risk: Risk.nullable(), reason_code: Name.nullable(), duration_ms: z.number().nonnegative(),
  }).strict(),
};
export const ToolResultSchema = z.discriminatedUnion('success', [
  z.object({ success: z.literal(true), output: z.json(), error: z.null(), ...Common }).strict(),
  z.object({ success: z.literal(false), output: z.null(), error: z.object({ code: ToolErrorCode, message: z.string() }).strict(), ...Common }).strict(),
]);
export type ToolResult = z.infer<typeof ToolResultSchema>;

/**
 * Runtime이 직접 실행하지 않는 호출을 넘기는 자리. 구현체는 아직 없습니다(호스트 연결은 S3, 판정과 실행은 S4).
 * 한 차례의 호출을 한 묶음으로 넘기고, 결과는 요청과 같은 순서와 개수로 받습니다.
 */
export interface ToolGateway { submit(batch: ToolRequest[], signal?: AbortSignal): Promise<ToolResult[]> }
/** Gateway와, 그 Gateway가 소유를 확인할 때 쓰는 실행 문맥. */
export interface GatewayLink { gateway: ToolGateway; permission: PermissionContext }
