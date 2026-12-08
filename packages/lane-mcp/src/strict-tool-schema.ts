/**
 * Keywords Gemini's function schema and other strict MCP validators reject.
 * ChatGPT's connector adds additionalProperties:false when it converts;
 * emitting it here makes Gemini drop the tool list.
 *
 * defer: one schema for every client. upgrade: per-client tool lists if a
 * connector rejects this stripped form.
 */
const DROP_KEYS = new Set([
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "definitions",
  "$comment",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "patternProperties",
  "propertyNames",
  "dependentRequired",
  "dependentSchemas",
  "dependencies",
  "if",
  "then",
  "else",
  "not",
  "oneOf",
  "allOf",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "contentMediaType",
  "contentEncoding",
  "contentSchema",
  "minProperties",
  "maxProperties",
  "uniqueItems",
  "additionalItems",
  "prefixItems",
  "contains",
  "minContains",
  "maxContains",
  "const",
  "examples",
  "example",
  "default",
  "nullable",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanSchema(node: unknown): Record<string, unknown> {
  if (!isPlainObject(node)) {
    return { type: "string" };
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROP_KEYS.has(key)) continue;
    if (key === "properties" && isPlainObject(value)) {
      const properties: Record<string, unknown> = {};
      for (const [name, property] of Object.entries(value)) {
        properties[name] = cleanSchema(property);
      }
      out.properties = properties;
      continue;
    }
    if (key === "items") {
      out.items = Array.isArray(value)
        ? value.map((item) => cleanSchema(item))
        : cleanSchema(value);
      continue;
    }
    if (key === "anyOf" && Array.isArray(value)) {
      out.anyOf = value.map((branch) => cleanSchema(branch));
      continue;
    }
    out[key] = value;
  }

  if (Array.isArray(out.type)) {
    const types = out.type.filter(
      (entry): entry is string => typeof entry === "string" && entry !== "null",
    );
    if (types.length === 1) {
      out.type = types[0];
    } else if (types.length === 0) {
      out.type = "string";
    } else {
      delete out.type;
      out.anyOf = types.map((type) => ({ type }));
    }
  }

  if (out.type === undefined && out.anyOf === undefined && out.enum === undefined) {
    out.type = "string";
  }
  return out;
}

/** Root input schemas are JSON Schema objects with no unsupported keywords. */
export function strictToolInputSchema(schema: unknown): Record<string, unknown> {
  const cleaned = cleanSchema(schema);
  if (cleaned.type !== "object") {
    cleaned.type = "object";
  }
  if (!isPlainObject(cleaned.properties)) {
    cleaned.properties = {};
  }
  return cleaned;
}
