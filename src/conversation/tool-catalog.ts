/**
 * The last tool catalog an agent reported, cached next to the OneBot workspace
 * so the settings picker still has names after a host restart, before the next
 * conversation builds an agent.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { sessionWorkspaceDirectory } from "./session-workspace"
import type { OneBotLocaleLabel, OneBotToolCatalog, OneBotToolInfo } from "../gateway"

function catalogFile(): string {
  return join(sessionWorkspaceDirectory(), ".tool-catalog.json")
}

function toolList(value: unknown): OneBotToolInfo[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (entry): entry is OneBotToolInfo =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as OneBotToolInfo).name === "string" &&
      typeof (entry as OneBotToolInfo).description === "string"
  )
}

function localeLabel(value: unknown): OneBotLocaleLabel | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const { namespace, key } = value as OneBotLocaleLabel
  return typeof namespace === "string" && typeof key === "string" ? { namespace, key } : undefined
}

/** The cached catalog, or undefined when the file is absent or malformed. */
export async function readCachedToolCatalog(): Promise<OneBotToolCatalog | undefined> {
  try {
    const parsed = JSON.parse(await readFile(catalogFile(), "utf8")) as Record<string, unknown>
    const tools = toolList(parsed.tools)
    const builtin = toolList(parsed.builtin)
    const builtinPlugin = typeof parsed.builtinPlugin === "string" ? parsed.builtinPlugin : undefined
    const builtinPluginLabel = localeLabel(parsed.builtinPluginLabel)
    if (
      tools.length === 0 &&
      builtin.length === 0 &&
      builtinPlugin === undefined &&
      builtinPluginLabel === undefined
    ) {
      return undefined
    }
    return {
      tools,
      builtin,
      ...(builtinPlugin === undefined ? {} : { builtinPlugin }),
      ...(builtinPluginLabel === undefined ? {} : { builtinPluginLabel })
    }
  } catch {
    return undefined
  }
}

/** Best-effort cache write; a read-only or missing directory just skips it. */
export async function writeCachedToolCatalog(catalog: OneBotToolCatalog): Promise<void> {
  try {
    const file = catalogFile()
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(catalog), "utf8")
  } catch {
    // The picker still works for this process; only the restart seed is lost.
  }
}
