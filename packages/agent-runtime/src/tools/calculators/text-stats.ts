export function textStats(args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !Object.hasOwn(record, 'text') || typeof record.text !== 'string' || record.text.length > 10_000) return undefined;
  const value = record.text;
  return {
    characters: [...value].length,
    words: value.trim() ? value.trim().split(/\s+/u).length : 0,
    lines: value === '' ? 0 : value.split(/\r\n|\r|\n/).length,
  };
}
