/**
 * Temporary migration bridge: converts the legacy hand-written JSON Schema
 * objects in tools.ts into permissive (all-optional) Zod raw shapes, so
 * not-yet-migrated tools can still be registered via McpServer.registerTool
 * during the phased Server -> McpServer migration.
 *
 * Every tool ends up here exactly once, then gets carved out into its own
 * hand-crafted Zod schema as its batch is migrated. Once every tool has been
 * migrated, this file is deleted.
 */

import { z, type ZodTypeAny } from 'zod';

function jsonPropertyToZod(prop: any): ZodTypeAny {
  let schema: ZodTypeAny;
  switch (prop?.type) {
    case 'string':
      schema = Array.isArray(prop.enum) ? z.enum(prop.enum as [string, ...string[]]) : z.string();
      break;
    case 'boolean':
      schema = z.boolean();
      break;
    case 'integer':
    case 'number':
      schema = z.number();
      break;
    case 'array':
      schema = z.array(prop.items ? jsonPropertyToZod(prop.items) : z.any());
      break;
    case 'object':
      schema = prop.properties
        ? z.object(
            Object.fromEntries(
              Object.entries(prop.properties).map(([key, value]) => [key, jsonPropertyToZod(value).optional()])
            )
          )
        : z.record(z.string(), z.any());
      break;
    default:
      schema = z.any();
  }
  if (typeof prop?.description === 'string') {
    schema = schema.describe(prop.description);
  }
  return prop?.default !== undefined ? schema.default(prop.default) : schema.optional();
}

/** Converts a tool's manual JSON Schema (`{type:'object', properties:{...}}`) into a permissive Zod raw shape. */
export function bridgeInputSchema(jsonSchema: any): Record<string, ZodTypeAny> {
  const properties = jsonSchema?.properties ?? {};
  return Object.fromEntries(
    Object.entries(properties).map(([key, prop]) => [key, jsonPropertyToZod(prop)])
  );
}
