// The advertised MCP input schemas use this small, dependency-free subset of
// JSON Schema. Validate before invoking a tool: malformed arguments must not
// silently change policy, trigger filesystem writes, or be coerced to defaults.
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function typeLabel(schema: Record<string, unknown>): string {
  if (schema.type === 'array' && record(schema.items) && schema.items.type === 'string') return 'an array of strings';
  if (schema.type === 'array') return 'an array';
  if (schema.type === 'object') return 'an object';
  if (schema.type === 'integer') return 'an integer';
  if (schema.type === 'string' || schema.type === 'number' || schema.type === 'boolean') return 'a ' + schema.type;
  return 'a supported value';
}

export function inputSchemaProblem(schema: Record<string, unknown>, value: unknown, label = 'arguments'): string | undefined {
  // All current union alternatives are typed, e.g. explain's string or
  // string-array result paths. The recursive test preserves valid unions.
  if (Array.isArray(schema.anyOf)) {
    const alternatives = schema.anyOf.filter(record);
    if (!alternatives.some((part) => inputSchemaProblem(part, value, label) === undefined)) {
      return label + ' must be ' + alternatives.map(typeLabel).join(' or ') + '.';
    }
  }
  const validType = schema.type === undefined
    || (schema.type === 'object' ? record(value)
      : schema.type === 'array' ? Array.isArray(value)
      : schema.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : schema.type === 'integer' ? typeof value === 'number' && Number.isInteger(value)
      : schema.type === 'string' || schema.type === 'boolean' ? typeof value === schema.type : false);
  if (!validType) return label + ' must be ' + typeLabel(schema) + '.';
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return label + ' must be at least ' + schema.minimum + '.';
    if (typeof schema.maximum === 'number' && value > schema.maximum) return label + ' must be at most ' + schema.maximum + '.';
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return label + ' must be ' + schema.enum.map((v) => JSON.stringify(v)).join(', ') + '.';

  if (record(value)) {
    const props = record(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !Object.hasOwn(value, key)) return JSON.stringify(key) + ' is required.';
      }
    }
    for (const key of Object.keys(value)) {
      // Names are caller data. Quote and cap them even on schema errors.
      const name = JSON.stringify(key.length > 100 ? key.slice(0, 100) + '...' : key);
      if (!Object.hasOwn(props, key)) {
        if (schema.additionalProperties === false) return 'Unknown argument ' + name + '.';
        continue;
      }
      const property = props[key];
      if (record(property)) {
        const problem = inputSchemaProblem(property, value[key], name);
        if (problem) return problem;
      }
    }
  }
  if (Array.isArray(value) && record(schema.items)) {
    for (const [index, item] of value.entries()) {
      const problem = inputSchemaProblem(schema.items, item, label + '[' + index + ']');
      if (problem) return problem;
    }
  }
  return undefined;
}
