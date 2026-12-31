import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { z } from 'zod';
import type { GenerationRecord } from '../generator/generate.js';
import { DraftResponseSchema, GeneratorRequestSchema } from '../generator/schema.js';
import { MAX_CASE_CRITERIA, MAX_CASES, MAX_CRITERION_CHARS, MAX_REPEAT, RejudgeError, type SavedEvaluation } from './generator.js';
import { MAX_REASON_CHARS } from './judge.js';
import { PLAN_CRITERIA, QUESTION_CRITERIA } from './plan-judge.js';

export const MAX_CASES_FILE_BYTES = 2_000_000;
/** One character is at most 6 bytes in JSON (an escaped control character). 500 more hold the other fields of a verdict, 10,000 those of a row. */
const MAX_ROW_BYTES = (Math.max(PLAN_CRITERIA.length, QUESTION_CRITERIA.length) + MAX_CASE_CRITERIA) * ((MAX_REASON_CHARS + MAX_CRITERION_CHARS) * 6 + 500) + 10_000;
/** Largest report or record this tool reads. Follows from the largest report it can write; the review items of a case are repeated in every row, so the case file counts once per repetition. */
export const MAX_REPORT_BYTES = MAX_CASES * MAX_REPEAT * MAX_ROW_BYTES + MAX_CASES_FILE_BYTES * MAX_REPEAT;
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
/** Reads a finished or stopped evaluation folder. Nothing in it is changed. `option` is the command option that named it. */
export async function loadEvaluation(folder: string, option = '--rejudge'): Promise<SavedEvaluation> {
  const directory = resolve(folder);
  try {
    const report = reportSchema.parse(await readJson(resolve(directory, 'report.json')));
    const items = await Promise.all(report.rows.map(async ({ case_id, repetition }) =>
      ({ case_id, repetition, record: recordSchema.parse(await readJson(resolve(directory, `${case_id}-${repetition}`, 'record.json'))) as unknown as GenerationRecord })));
    return { id: basename(directory), mode: report.mode, max_repairs: report.max_repairs, planned: report.planned, repeat: Math.max(...report.rows.map(r => r.repetition)), items };
  } catch { throw new RejudgeError(`${option}에는 report.json과 요청별 record.json이 있는 평가 폴더를 적으세요.`); }
}
