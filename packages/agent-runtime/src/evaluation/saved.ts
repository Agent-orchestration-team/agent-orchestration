import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { z } from 'zod';
import type { GenerationRecord } from '../generator/generate.js';
import { DraftResponseSchema, GeneratorRequestSchema } from '../generator/schema.js';
import { MAX_CASES, MAX_REPEAT, RejudgeError, type SavedEvaluation } from './generator.js';

/** Largest report or record this tool reads: 500 scored rows with their reasons fit. */
export const MAX_REPORT_BYTES = 10_000_000;
export async function readJson(path: string, limit = MAX_REPORT_BYTES): Promise<unknown> {
  if ((await stat(path)).size > limit) throw new Error('FILE_LIMIT');
  return JSON.parse(await readFile(path, 'utf8'));
}
const reportSchema = z.object({
  mode: z.enum(['demo', 'live']), max_repairs: z.number().int().min(0).max(5), planned: z.number().int().min(1).max(MAX_CASES * MAX_REPEAT),
  // The ID and number become a folder name, so only the two known forms are accepted.
  rows: z.array(z.object({ case_id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), repetition: z.number().int().min(1).max(MAX_REPEAT) })).min(1).max(MAX_CASES * MAX_REPEAT),
});
const recordSchema = z.looseObject({ request: GeneratorRequestSchema, outcome: z.enum(['draft', 'needs_clarification', 'failed']), response: DraftResponseSchema.nullable(), validation: z.looseObject({ passed: z.boolean() }).nullable(), stats: z.looseObject({}), attempts: z.array(z.looseObject({})) });
/** Reads a finished or stopped evaluation folder. Nothing in it is changed. */
export async function loadEvaluation(folder: string): Promise<SavedEvaluation> {
  const directory = resolve(folder);
  try {
    const report = reportSchema.parse(await readJson(resolve(directory, 'report.json')));
    const items = await Promise.all(report.rows.map(async ({ case_id, repetition }) =>
      ({ case_id, repetition, record: recordSchema.parse(await readJson(resolve(directory, `${case_id}-${repetition}`, 'record.json'))) as unknown as GenerationRecord })));
    return { id: basename(directory), mode: report.mode, max_repairs: report.max_repairs, planned: report.planned, repeat: Math.max(...report.rows.map(r => r.repetition)), items };
  } catch { throw new RejudgeError('--rejudge에는 report.json과 요청별 record.json이 있는 평가 폴더를 적으세요.'); }
}
