import z from "@deepseek-ai/schemastery"
import type { Volatile } from "@deepseek-ai/cordis"
import { FIELD_SPECS, type FieldSpec, type OneBotConfig } from "./fields"
import { zh } from "../locale"

/**
 * Build one field's host validation schema from its declaration. The value
 * type, default and numeric range all come from `FIELD_SPECS`, so the schema
 * cannot drift from the configuration type it is cast to below.
 */
function fieldSchema(spec: FieldSpec): any {
  switch (spec.type) {
    case "number": {
      let schema = z.number()
      if (spec.min !== undefined) schema = schema.min(spec.min)
      if (spec.max !== undefined) schema = schema.max(spec.max)
      if (spec.step !== undefined) schema = schema.step(spec.step)
      return schema
    }
    case "boolean":
      return z.boolean()
    case "strings":
      return z.array(z.string())
    case "enum":
      return z.union([...(spec.options ?? [])])
    default:
      return z.string()
  }
}

/**
 * The host configuration schema, derived from the same field table as the
 * settings page. Descriptions reuse the page hints so one field has one text.
 */
export const Config: z<Volatile<OneBotConfig>> = z
  .object(
    Object.fromEntries(
      FIELD_SPECS.map((spec) => [
        spec.key,
        fieldSchema(spec)
          .default(spec.default)
          .description(zh[`${spec.key}Hint`])
      ])
    )
  )
  .volatile() as z<Volatile<OneBotConfig>>
