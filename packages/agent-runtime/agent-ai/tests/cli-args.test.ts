import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs } from 'node:util';
import { argErrorMessage } from '../src/cli-args.js';

const fail = (args: string[]) => { try { parseArgs({ args, options: { cases: { type: 'string' }, live: { type: 'boolean' } }, strict: true }); } catch (e) { return argErrorMessage(e); } return 'no error'; };

test('명령 인수 오류는 권한 문구 대신 무엇이 틀렸는지 알려 준다', () => {
  assert.match(fail(['--live', '--cases'])!, /^--cases 뒤에 값이 없습니다/);
  assert.match(fail(['--bogus'])!, /^알 수 없는 옵션입니다: --bogus/);
  assert.match(fail(['--live', 'extended.json'])!, /옵션 없이 들어간 값이 있습니다: extended\.json/);
  assert.equal(argErrorMessage(new Error('다른 오류')), null);
});
