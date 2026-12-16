// Node's parseArgs reports a bad command line in English with a code. Every CLI's catch-all used to hide that behind a
// generic "check settings, input files and write permission" line, which sent a user hunting for a permission problem
// when only the path after --cases was missing. Print what is actually wrong instead.
export function argErrorMessage(e: unknown): string | null {
  const code = (e as { code?: unknown } | null)?.code;
  const message = e instanceof Error ? e.message : '';
  if (typeof code !== 'string' || !code.startsWith('ERR_PARSE_ARGS')) return null;
  const option = /'(--?[\w-]+)/.exec(message)?.[1] ?? '';
  const value = /argument '([^']*)'/i.exec(message)?.[1] ?? /Unexpected argument '([^']*)'/.exec(message)?.[1] ?? '';
  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && /argument missing/.test(message)) return `${option} 뒤에 값이 없습니다. 예: ${option} 파일경로. 명령이 중간에 끊기지 않았는지 확인하세요.`;
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return `알 수 없는 옵션입니다: ${option}. --help로 옵션 목록을 확인하세요.`;
  if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') return `옵션 없이 들어간 값이 있습니다: ${value}. 값 앞에 옵션 이름(예: --case)을 붙였는지, 공백이 든 경로를 따옴표로 감쌌는지 확인하세요.`;
  return `명령 옵션이 올바르지 않습니다: ${message}`;
}
/** For a CLI's top-level catch: prints the argument error and sets the exit code; false when it is some other error. */
export function printArgError(e: unknown): boolean {
  const message = argErrorMessage(e);
  if (!message) return false;
  console.error(message); process.exitCode = 1; return true;
}
