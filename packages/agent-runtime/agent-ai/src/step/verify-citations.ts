import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {citationSchema,resolveCitations,type CitationSource} from './citations.js';
import {maxCitations,type CitationRequirement} from './citation-policy.js';
import type {PassageReport} from './passages.js';

const storedCitation=citationSchema.extend({
  source:z.object({node:z.string(),port:z.string()}).strict(),
  artifactId:z.string().optional(),start:z.int().nonnegative(),end:z.int().positive(),
}).strict();

const record=z.object({
  status:z.enum(['completed','needs_review','revised']),
  outputs:z.unknown().optional(),draftOutputs:z.unknown().optional(),nodeId:z.string().optional(),
  citations:z.array(storedCitation).max(maxCitations),
  metadata:z.object({contextSelection:z.object({inputs:z.array(z.unknown()).max(30)}).optional()}),
});

export type StoredStepKind={kind:'work'}|{kind:'writer'|'review';nodeId:string};
type ProblemCode='INVALID_EVIDENCE_RECORD'|'SOURCE_VERSION_MISMATCH'|'INVALID_CITATION';
function failure(code:ProblemCode,message:string) {
  return {ok:false as const,code,message};
}

// The caller supplies the trusted step contract and original source bindings.
// Rebuild coordinates first, then compare them to the coordinates in the stored record.
export function verifyStoredCitations(raw:unknown,kind:StoredStepKind,contract:z.ZodType<Record<string,unknown>>,
  sources:ReadonlyMap<string,CitationSource>,requirements:readonly CitationRequirement[],snapshots?:readonly PassageReport[]) {
  const parsed=record.safeParse(raw);
  if (!parsed.success) return failure('INVALID_EVIDENCE_RECORD','인용과 메타데이터가 있는 단계 결과가 필요합니다.');
  const stored=parsed.data;
  if ((stored.status==='revised' && (kind.kind!=='writer' || stored.nodeId!==kind.nodeId)) ||
      (stored.status==='needs_review' && kind.kind!=='review'))
    return failure('INVALID_EVIDENCE_RECORD','저장된 결과 종류와 검증할 단계가 다릅니다.');
  const outputs=contract.safeParse(stored.status==='needs_review' ? stored.draftOutputs : stored.outputs);
  if (!outputs.success) return failure('INVALID_EVIDENCE_RECORD','저장된 출력이 해당 단계의 출력 계약과 다릅니다.');
  const reports=stored.metadata.contextSelection?.inputs;
  if (reports || snapshots) {
    // Port order in a host's selection list is immaterial. Compare every stored field per port.
    if (!reports || !snapshots || reports.length!==snapshots.length ||
        !snapshots.every(s=>reports.some(r=>isDeepStrictEqual(r,s))))
      return failure('SOURCE_VERSION_MISMATCH','저장된 발췌 기록과 현재 원문 버전 또는 구간이 다릅니다.');
  }
  const proposals=stored.citations.map(({inputPort,outputPort,quote})=>({inputPort,outputPort,quote}));
  const checked=resolveCitations(proposals,sources,outputs.data,requirements);
  if (!checked.ok) return failure('INVALID_CITATION',checked.message);
  if (!isDeepStrictEqual(stored.citations,checked.citations))
    return failure('INVALID_CITATION','저장된 인용의 출처·파일 ID 또는 위치가 현재 원문과 다릅니다.');
  return {ok:true as const,citationCount:checked.citations.length,
    citedOutputPorts:[...new Set(checked.citations.map(c=>c.outputPort))],
    snapshotPorts:(snapshots ?? []).map(s=>s.port)};
}
