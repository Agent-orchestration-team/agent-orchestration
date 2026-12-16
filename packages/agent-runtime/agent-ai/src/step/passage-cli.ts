import {readFile,stat} from 'node:fs/promises';
import {PassageSelectionsSchema} from './passages.js';

export class PassageFileError extends Error {}

export async function passageOptions(path:string|undefined) {
  if (path===undefined) return {};
  if ((await stat(path)).size>128_000) throw new PassageFileError('발췌 설정 파일은 128 KB 이하여야 합니다.');
  const json:unknown=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));
  const parsed=PassageSelectionsSchema.safeParse(json);
  if (!parsed.success) throw new PassageFileError('INVALID_PASSAGE_SELECTION · 발췌 설정 위치 '+parsed.error.issues.map(i=>i.path.join('.') || '배열').join(', '));
  return {passages:parsed.data};
}
