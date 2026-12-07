import type { Context } from "@deepseek-ai/cordis"

/**
 * 设置页写 profile 补丁时用的那条通道（`ctx.settings`）。
 *
 * 只声明用到的三个成员：宿主没有这个服务、或整份 profile 只读时，插件安静跳过，
 * 不把 `settings` 加进 `inject` 以免在没有设置界面的宿主上直接起不来。
 */
interface SettingsSurface {
  readonly writable: boolean
  describe(): ReadonlyArray<SettingsEntry>
  mutate(
    ns: string,
    ops: ReadonlyArray<{ readonly op: "set"; readonly path: readonly string[]; readonly value: unknown }>,
    expectedRevision?: number
  ): Promise<void>
}

interface SettingsEntry {
  readonly ns: string
  readonly value: unknown
  readonly revision: number
}

/** 结果只用于日志，不改变调用方的控制流。 */
export type SystemRoleOutcome = "set" | "present" | "unmatched" | "unavailable" | "failed"

const PREFERRED_ENTRY = "llm-pi-ai"
const FIELD = "supportsDeveloperRole"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 条目里该 provider 的 compat 子树；没有就返回 undefined。 */
function providersOf(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  const providers = value.providers
  return isRecord(providers) ? providers : undefined
}

/** 已显式写过的 `supportsDeveloperRole`；`undefined` 表示缺省。 */
function declaredRole(value: unknown, provider: string): unknown {
  const entry = providersOf(value)?.[provider]
  if (!isRecord(entry)) return undefined
  const compat = entry.compat
  return isRecord(compat) ? compat[FIELD] : undefined
}

/** 选承载该 provider 的配置条目，优先 `llm-pi-ai` 这个既有 id。 */
function chooseEntry(
  entries: readonly SettingsEntry[],
  provider: string
): SettingsEntry | undefined {
  const candidates = entries.filter((entry) => provider in (providersOf(entry.value) ?? {}))
  return candidates.find((entry) => entry.ns === PREFERRED_ENTRY) ?? candidates[0]
}

/**
 * 让宿主把系统提示词按 `system` 角色发给这条路由。
 *
 * 第三方 OpenAI 兼容网关常常只实现 `system`/`user`/`assistant`/`tool`，遇到
 * `developer` 会静默丢掉整条人格；而宿主没有全局默认、patch 的 provider 配置
 * 又只能整段替换，所以只能借设置页同一条通道补一个键。已经写过（无论 true 还是
 * false）就不动，因此可反复执行，也尊重用户显式配置。
 *
 * @param ctx - 插件上下文，用来取 `settings` 服务。
 * @param provider - 本次对话实际使用的 provider id；空串表示跟随宿主默认失败。
 * @returns 本次动作，用于调用方记日志。
 */
export async function ensureSystemRoleDefault(
  ctx: Context,
  provider: string
): Promise<SystemRoleOutcome> {
  if (provider === "") return "unmatched"
  // 宿主没有设置服务时 `ctx.get` 返回 undefined；取服务或读 `writable` 抛错也只
  // 说明这一轮不能写，交给下一轮重试。
  let settings: SettingsSurface | undefined
  try {
    settings = ctx.get("settings") as SettingsSurface | undefined
  } catch {
    return "unavailable"
  }
  if (settings === undefined) return "unavailable"
  let writable: boolean
  try {
    writable = settings.writable
  } catch {
    return "unavailable"
  }
  if (writable !== true) return "unavailable"

  let entries: readonly SettingsEntry[]
  try {
    entries = settings.describe()
  } catch {
    return "unavailable"
  }
  const entry = chooseEntry(entries, provider)
  if (entry === undefined) return "unmatched"
  if (declaredRole(entry.value, provider) !== undefined) return "present"

  try {
    await settings.mutate(
      entry.ns,
      [{ op: "set", path: ["providers", provider, "compat", FIELD], value: false }],
      entry.revision
    )
  } catch {
    return "failed"
  }
  return "set"
}
