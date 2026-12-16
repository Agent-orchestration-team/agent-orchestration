import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { redactSecrets } from '../execution/report.js';
import { atomicWrite } from '../execution/store.js';
import { previewGeneration } from '../generator/preview.js';
import { createGenerationProvider } from '../generator/provider.js';
import { backend } from '../providers/config.js';
import { comparisonMarkdown, evaluatePair, patternCases, patternDemo, variants, type PatternRow } from './pattern.js';
import { readReview, reviewMarkdown, reviewTemplate } from './pattern-review.js';
import { printArgError } from '../cli-args.js';

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}
const writeText = (path: string, value: string) => atomicWrite(path, redactSecrets(value, process.env));
const writeJson = (path: string, value: unknown) => writeText(path, JSON.stringify(value, null, 2));

async function summarizeReviews(dir: string) {
  const report = z.object({
    mode: z.enum(['demo','live']), rows: z.array(z.object({
      case_id: z.string(), variant: z.enum(variants), id: z.string().uuid(), final_passed: z.boolean(),
    })),
  }).parse(await readJson(resolve(dir, 'report.json')));
  const reviews = [];
  for (const c of patternCases) {
    const template = reviewTemplate(c, report.rows);
    if (!template) continue;
    reviews.push(readReview(await readJson(resolve(dir, c.id, 'review.json')), template));
  }
  if (!reviews.length) throw new Error('검토 가능한 계획 쌍이 없습니다.');
  const output = resolve(dir, 'human-review.md');
  await writeText(output, reviewMarkdown(reviews, report.mode));
  console.log('사람 검토 결과', output);
}

async function main() {
  const { values } = parseArgs({ options: {
    demo: {type:'boolean'}, live: {type:'boolean'}, case: {type:'string'}, review: {type:'string'}, help: {type:'boolean'},
  }});
  if (values.help) {
    console.log('npm run evaluate:pattern -- --demo\nnpm run evaluate:pattern -- --live --case decision_clear\nnpm run evaluate:pattern -- --review .local/pattern-evaluations/평가ID');
    return;
  }
  if ([values.demo,values.live,values.review !== undefined].filter(Boolean).length !== 1)
    throw new Error('--demo, --live, --review 중 하나를 지정하세요.');
  if (values.review !== undefined) {
    if (!values.review.trim() || values.case !== undefined) throw new Error('--review에는 평가 폴더만 지정하세요.');
    return summarizeReviews(resolve(values.review));
  }
  const cases = patternCases.filter(c => values.case === undefined || c.id === values.case);
  if (!cases.length) throw new Error('지원 사례 ' + patternCases.map(c => c.id).join(', '));
  const mode = values.live ? 'live' : 'demo';
  const live = values.live ? createGenerationProvider(process.env) : null;
  const limits = live && backend(process.env) !== 'direct' ? {maxOutputTokens:16384} : {};
  const dir = resolve('.local/pattern-evaluations', randomUUID());
  const abort = new AbortController();
  const cancel = () => abort.abort();
  const rows: PatternRow[] = [];
  const planned = cases.length * variants.length;
  const saveSummary = async () => {
    await writeJson(resolve(dir, 'report.json'), {mode, planned, cancelled: abort.signal.aborted, rows});
    await writeText(resolve(dir, 'summary.md'), comparisonMarkdown(rows, mode, planned, abort.signal.aborted));
  };
  process.once('SIGINT',cancel);
  try {
    console.log(mode === 'demo' ? '[DEMO] 고정 응답으로 비교합니다.' : '[LIVE] 같은 모델로 사례마다 두 번 생성합니다. 보정과 재시도는 추가 호출됩니다.');
    console.log('평가 폴더', dir);
    await writeJson(resolve(dir, 'cases.json'), cases);
    for (const c of cases) {
      if (abort.signal.aborted) break;
      await evaluatePair(c, live ?? patternDemo(c), limits, abort.signal, async (row, record) => {
        const folder = resolve(dir, c.id, row.variant);
        await writeJson(resolve(folder, 'record.json'), record);
        if (row.final_passed) await writeText(resolve(folder, 'plan.md'), previewGeneration(record).markdown);
        rows.push(row);
        const template = reviewTemplate(c, rows);
        if (template) await writeJson(resolve(dir,c.id,'review.json'), template);
        await saveSummary();
      });
    }
    await saveSummary();
    console.log('비교 결과', resolve(dir, 'summary.md'));
    if (abort.signal.aborted) process.exitCode = 130;
    else if (rows.some(row => !row.matched || !row.final_passed)) process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT',cancel);
  }
}

main().catch((error: unknown) => { if (printArgError(error)) return; 
  console.error(redactSecrets(error instanceof Error ? error.message : '평가 기록을 확인하세요.', process.env));
  process.exitCode = 1;
});
