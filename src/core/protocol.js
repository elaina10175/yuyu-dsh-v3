import { readFileSync } from 'node:fs';

const { $defs } = JSON.parse(readFileSync(new URL('../../contracts/core-v1/schema.json', import.meta.url), 'utf8'));

export const isCoreId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}(?![\s\S])/u.test(value);

function validTimestamp(value) {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?![\s\S])/iu.test(value)
      || !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day;
}

// Evaluate the JSON Schema keywords used in the frozen v1 contract.
function matches(schema, value) {
  if (schema.$ref === '#/$defs/id') return isCoreId(value);
  if (schema.$ref) return matches($defs[schema.$ref.slice('#/$defs/'.length)], value);
  if ('const' in schema && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.oneOf && schema.oneOf.filter(option => matches(option, value)).length !== 1) return false;
  switch (schema.type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        && (schema.required ?? []).every(key => Object.hasOwn(value, key))
        && Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties, key)
          ? matches(schema.properties[key], item) : schema.additionalProperties !== false);
    case 'array':
      return Array.isArray(value) && value.length <= (schema.maxItems ?? Infinity)
        && (!schema.uniqueItems || new Set(value).size === value.length)
        && value.every(item => matches(schema.items, item));
    case 'string': {
      if (typeof value !== 'string') return false;
      const size = Array.from(value).length;
      return size >= (schema.minLength ?? 0) && size <= (schema.maxLength ?? Infinity)
        && (!schema.pattern || new RegExp(schema.pattern, 'u').test(value))
        && (schema.format !== 'date-time' || validTimestamp(value));
    }
    case 'integer':
      return Number.isSafeInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return true;
  }
}

export const matchesCore = (name, value) => matches($defs[name], value);

export function publicSnapshot(snapshot) {
  const dto = Object.fromEntries(Object.keys($defs.snapshot.properties).map(key => [key, snapshot?.[key]]));
  if (!matchesCore('snapshot', dto)) throw new Error('Invalid Core persona snapshot');
  return dto;
}

export class CoreRequestError extends Error {
  constructor(status, code, message, hint) {
    super(message);
    Object.assign(this, { status, code, hint });
  }
}
