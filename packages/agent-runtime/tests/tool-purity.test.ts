import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// effect: "none" 도구는 파일·네트워크·프로세스·Secret에 닿지 않아야 합니다(보안·권한 설계 3.2).
// 금지 목록만 두면 `node:fs/promises`처럼 빠지는 이름이 생기므로, 같은 폴더의 파일 말고는 import를 모두 막습니다.
// 실수를 잡는 검사입니다. 일부러 숨긴 코드까지 막지는 못합니다.
const folder = fileURLToPath(new URL('../src/tools/calculators/', import.meta.url));
const globals = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'navigator', 'process', 'require', 'module', 'globalThis', 'global', 'eval', 'Function']);
function violations(source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const from = (node.moduleSpecifier as ts.StringLiteral).text;
      if (!/^\.\/[a-z0-9-]+\.js$/.test(from)) found.push(from);
    }
    if (ts.isImportEqualsDeclaration(node)) found.push('import =');
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) found.push('import()');
    if (ts.isIdentifier(node) && globals.has(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('tool.ts', source, ts.ScriptTarget.ES2022));
  return found;
}

test('effect: "none" 도구 폴더는 밖의 모듈과 전역 입출력을 쓰지 않는다', () => {
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' });
  assert.ok(files.includes('text-stats.ts'));
  for (const file of files) {
    assert.match(file, /^[a-z0-9-]+\.ts$/, `${file}: 하위 폴더와 다른 형식은 두지 않습니다.`);
    assert.deepEqual(violations(readFileSync(folder + file, 'utf8')), [], file);
  }
});
test('검사는 파일·네트워크·프로세스에 닿는 코드를 찾아낸다', () => {
  for (const [source, expected] of [
    ["import { readFileSync } from 'node:fs';", 'node:fs'], ["import { readFile } from 'fs/promises';", 'fs/promises'],
    ["import net from 'node:net';", 'node:net'], ["export * from 'node:child_process';", 'node:child_process'],
    ["import { post } from '../../providers/http.js';", '../../providers/http.js'], ["import cp = require('node:child_process');", 'import ='],
    ["const fs = await import('node:' + 'fs');", 'import()'], ["await fetch('https://example.com');", 'fetch'],
    ["globalThis['fetch']('https://example.com');", 'globalThis'], ["process.getBuiltinModule('node:fs');", 'process'], ["const send = fetch;", 'fetch'],
  ] as const) assert.ok(violations(source).includes(expected), source);
  assert.deepEqual(violations("import { textStats } from './text-stats.js'; // fetch\nconst note = 'node:fs';"), []);
});
