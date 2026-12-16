import {readFile,stat} from 'node:fs/promises';

export async function jsonFile(path:string|URL,limit=2_000_000):Promise<unknown> {
  if ((await stat(path)).size>limit) throw new Error('입력 JSON 파일 크기 한도를 초과했습니다.');
  return JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));
}
