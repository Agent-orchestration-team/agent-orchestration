// Claude structured outputs reject some JSON Schema keywords (string length, numeric bounds, regex, array sizes above 1).
// They are removed only from the schema sent to the model; local zod validation still enforces every original constraint.
const DROP = new Set(['minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems']);
export function claudeCompatibleSchema<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(claudeCompatibleSchema) as T;
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (DROP.has(key)) continue;
    if (key === 'minItems' && typeof value === 'number' && value > 1) continue;
    // Keys inside `properties` are field names, not keywords: recurse into their values only.
    out[key] = key === 'properties' && value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, claudeCompatibleSchema(v)]))
      : claudeCompatibleSchema(value);
  }
  return out as T;
}
export const schemaFor = <T>(provider: string | undefined, schema: T): T => provider === 'claude' ? claudeCompatibleSchema(schema) : schema;
