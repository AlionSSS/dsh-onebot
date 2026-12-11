import { React, ui } from './runtime'
import { CommandsPanel } from './commands'
import { FieldRow } from './fields'
import { SessionAdmin } from './sessions'
import { ToolsPanel } from './tools'
import { StatusStrip, type StatusState } from './status'
import {
  appliesToMode,
  changed,
  fieldOf,
  formatValue,
  groups,
  isConnectionField,
  parseValue,
  urlSchemeOk,
  type FieldSpec,
  type ModelSelectionPair,
  type TransportMode
} from '../config/field-schema'
import { styles } from './styles'
import type { GroupSpec } from '../config/fields'
import type { OneBotBuiltinToolGroup, OneBotLocaleLabel } from '../gateway'
import type { ModelCatalogResult, SettingsController, ToolCatalogResult } from './controller'

/** How often the strip re-reads the host while the page is visible. */
const POLL_MS = 3000

/** A write that has not settled by now is reported instead of spinning forever. */
const SAVE_TIMEOUT_MS = 15000

/** The group that renders the command reference under its governance row. */
const COMMANDS_GROUP = 'commands'

type Draft = Record<string, string | boolean>

/** A row to scroll to and focus once its tab has rendered. */
type FocusTarget = { readonly key: string; readonly nonce: number }

type Notice = { readonly tone: 'ok' | 'error'; readonly text: string } | undefined

/**
 * The configuration groups as underline tabs. Groups are never filtered out, so
 * the strip is stable; only their fields change with the transport mode.
 */
function TabBar(props: {
  groups: readonly GroupSpec[]
  active: string
  t: any
  dirtyIn: (id: string) => number
  errorIn: (id: string) => number
  onSelect: (id: string) => void
}) {
  const refs = React.useRef({} as Record<string, HTMLButtonElement | null>)
  const barRef = React.useRef(null)
  const [fade, setFade] = React.useState(false)
  // A soft edge only when the strip actually scrolls; at full width it would
  // otherwise dim the first and last labels for no reason.
  React.useEffect(() => {
    const node = barRef.current
    if (node === null) return undefined
    const measure = () => setFade(node.scrollWidth > node.clientWidth + 1)
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [props.groups.length])
  const move = (event: any) => {
    const index = props.groups.findIndex((group) => group.id === props.active)
    let next: number | undefined
    if (event.key === 'ArrowRight') next = (index + 1) % props.groups.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + props.groups.length) % props.groups.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = props.groups.length - 1
    if (next === undefined) return
    event.preventDefault()
    const id = props.groups[next].id
    props.onSelect(id)
    refs.current[id]?.focus()
    refs.current[id]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  return (
    <div
      ref={barRef}
      role="tablist"
      aria-label={props.t('tabsLabel')}
      style={
        fade
          ? {
              ...styles.tabBar,
              WebkitMaskImage:
                'linear-gradient(to right, transparent 0, #000 12px, #000 calc(100% - 12px), transparent 100%)',
              maskImage:
                'linear-gradient(to right, transparent 0, #000 12px, #000 calc(100% - 12px), transparent 100%)'
            }
          : styles.tabBar
      }
      onKeyDown={move}
    >
      {props.groups.map((group) => {
        const active = group.id === props.active
        const errors = props.errorIn(group.id)
        const pending = props.dirtyIn(group.id)
        return (
          <button
            key={group.id}
            ref={(node: HTMLButtonElement | null) => {
              refs.current[group.id] = node
            }}
            type="button"
            role="tab"
            id={`onebot-tab-${group.id}`}
            aria-selected={active}
            aria-controls={`onebot-tabpanel-${group.id}`}
            tabIndex={active ? 0 : -1}
            style={styles.tab(active)}
            onClick={() => props.onSelect(group.id)}
          >
            {props.t(group.id)}
            {errors > 0 ? (
              <span style={styles.tabBadge(true)}>{errors}</span>
            ) : pending > 0 ? (
              <span style={styles.tabBadge(false)}>{pending}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

/** The main-column OneBot page: the settings body inside the panel's own scroll area. */
export function OneBotPanelPage(props: {
  t: any
  settings: SettingsController
  translate?: (namespace: string, key: string) => string | undefined
}) {
  return (
    <section style={styles.panel}>
      <div style={styles.panelScroll}>
        <div style={styles.panelContent}>
          <OneBotSettingsPage {...props} />
        </div>
      </div>
    </section>
  )
}

/** The OneBot settings section: live status on top, five editable groups below. */
function OneBotSettingsPage(props: {
  t: any
  settings: SettingsController
  translate?: (namespace: string, key: string) => string | undefined
}) {
  const { t, settings } = props
  const view = React.useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot
  )
  const [draft, setDraft] = React.useState({} as Draft)
  const [tab, setTab] = React.useState('connection' as string)
  const [sessionsOpen, setSessionsOpen] = React.useState(false)
  const [focusTarget, setFocusTarget] = React.useState(undefined as FocusTarget | undefined)
  const [confirming, setConfirming] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [notice, setNotice] = React.useState(undefined as Notice)
  const [status, setStatus] = React.useState({ phase: 'loading' } as StatusState)
  const [catalog, setCatalog] = React.useState(undefined as ModelCatalogResult | undefined)
  const [tools, setTools] = React.useState(undefined as ToolCatalogResult | undefined)
  // The model picker's contents come from the host registry, so they are read
  // once per mount; leaving and returning to the section picks up new providers.
  React.useEffect(() => {
    let disposed = false
    void settings.models().then((result) => {
      if (!disposed) setCatalog(result)
    })
    return () => {
      disposed = true
    }
  }, [settings])
  // The allowlist picker lists the host registry, so it is read once per mount.
  React.useEffect(() => {
    let disposed = false
    void settings.tools().then((result) => {
      if (!disposed) setTools(result)
    })
    return () => {
      disposed = true
    }
  }, [settings])
  // The confirmation replaces the save bar, so a click can never look inert.
  const dockRef = React.useRef(null)
  React.useEffect(() => {
    if (confirming) dockRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [confirming])

  // Poll only while the page is on screen: a hidden tab must not keep asking.
  React.useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setInterval> | undefined
    const tick = async () => {
      const result = await settings.status()
      if (disposed) return
      setStatus(
        result.ok
          ? { phase: 'ready', value: result.value }
          : { phase: 'failed', message: result.message }
      )
    }
    const start = () => {
      if (timer !== undefined) return
      void tick()
      timer = setInterval(() => {
        void tick()
      }, POLL_MS)
    }
    const stop = () => {
      if (timer === undefined) return
      clearInterval(timer)
      timer = undefined
    }
    const sync = () => {
      if (document.hidden) stop()
      else start()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      disposed = true
      stop()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [settings])

  const values: Readonly<Record<string, any>> = view.values ?? {}
  const editable = view.status === 'ready' && view.writable
  const catalogFailure =
    catalog !== undefined && !catalog.ok
      ? t('modelCatalogFailed', { message: catalog.message })
      : undefined
  const toolsFailure = tools !== undefined && !tools.ok ? tools.message : undefined
  // Plugins name their own tool groups; reuse the locale entry each plugin's
  // sidebar renders so both surfaces show the same translated name.
  const resolvePluginTitle = (
    plugin: string | undefined,
    label: OneBotLocaleLabel | undefined
  ): string | undefined => {
    if (label !== undefined) {
      const text = props.translate?.(label.namespace, label.key)
      if (text !== undefined) return text
    }
    return plugin
  }
  const currentTools = tools as ToolCatalogResult | undefined
  const builtinPluginTitle =
    currentTools?.ok === true
      ? resolvePluginTitle(currentTools.value.builtinPlugin, currentTools.value.builtinPluginLabel)
      : undefined
  const builtinGroups =
    currentTools?.ok === true && currentTools.value.builtinGroups !== undefined
      ? currentTools.value.builtinGroups.map((group: OneBotBuiltinToolGroup) => ({
          title: resolvePluginTitle(group.plugin, group.label),
          tools: group.tools
        }))
      : undefined
  // The transport-mode menu decides which connection fields are worth showing:
  // forward mode never reads the listen triple, server modes never read the peer URL.
  const mode = ((Object.hasOwn(draft, 'transport') ? draft.transport : values.transport) ??
    'forward-ws') as TransportMode
  const visibleGroups = groups.map((group) => ({
    ...group,
    fields: group.fields.filter((field) => appliesToMode(field, mode))
  }))
  const visibleKeys = new Set(visibleGroups.flatMap((group) => group.fields.map((field) => field.key)))
  /** The stored value one row edits; a model row spans the provider/model pair. */
  const stored = (spec: FieldSpec) =>
    spec.kind === 'model'
      ? { provider: values.modelProvider ?? '', model: values.model ?? '' }
      : values[spec.key]
  /** What the row shows: the staged draft, or the stored value. */
  const display = (spec: FieldSpec) =>
    Object.hasOwn(draft, spec.key) ? draft[spec.key] : formatValue(spec, stored(spec))
  const invalid = new Map<string, string>()
  const dirty: string[] = []
  for (const key of Object.keys(draft)) {
    if (!visibleKeys.has(key)) continue
    const spec = fieldOf(key)
    if (spec === undefined) continue
    const parsed = parseValue(spec, draft[key])
    if (parsed === undefined) {
      invalid.set(
        key,
        spec.kind === 'model'
          ? t('modelIncomplete')
          : spec.kind === 'number'
            ? spec.max === undefined
              ? t('invalidNumber', { min: spec.min ?? 0 })
              : t('invalidRange', { min: spec.min ?? 0, max: spec.max })
            : t('invalidEmpty')
      )
      continue
    }
    if (key === 'url' && typeof parsed === 'string' && !urlSchemeOk(parsed)) {
      invalid.set(key, t('invalidUrlScheme', { scheme: 'ws://' }))
      continue
    }
    if (changed(spec, draft[key], stored(spec))) dirty.push(key)
  }
  const rebuilds = dirty.some(isConnectionField)

  const edit = (key: string, next: string | boolean) => {
    setNotice(undefined)
    setConfirming(false)
    setDraft((previous: Draft) => ({ ...previous, [key]: next }))
  }

  /** Roles currently allowed to run one adapter command. */
  const rolesOf = (key: string): string[] => {
    const spec = fieldOf(key)
    if (spec === undefined) return []
    const parsed = parseValue(spec, display(spec))
    return Array.isArray(parsed) ? parsed.map(String) : []
  }
  const toggleRole = (key: string, role: string, on: boolean) => {
    const next = new Set(rolesOf(key))
    if (on) next.add(role)
    else next.delete(role)
    edit(key, [...next].join(','))
  }
  /** Global tools currently kept by the allowlist; empty means every tool. */
  const toolsOf = (): string[] => {
    const spec = fieldOf('allowedTools')
    if (spec === undefined) return []
    const parsed = parseValue(spec, display(spec))
    return Array.isArray(parsed) ? parsed.map(String) : []
  }
  const toggleTool = (name: string, on: boolean) => {
    const next = new Set(toolsOf())
    if (on) next.add(name)
    else next.delete(name)
    edit('allowedTools', [...next].sort().join(','))
  }
  /** Memory tools the adapter must leave unregistered; empty keeps them all. */
  const blockedBuiltinOf = (): string[] => {
    const spec = fieldOf('disabledBuiltinTools')
    if (spec === undefined) return []
    const parsed = parseValue(spec, display(spec))
    return Array.isArray(parsed) ? parsed.map(String) : []
  }
  const toggleBuiltin = (name: string, on: boolean) => {
    const next = new Set(blockedBuiltinOf())
    if (on) next.delete(name)
    else next.add(name)
    edit('disabledBuiltinTools', [...next].sort().join(','))
  }

  const commit = async () => {
    const ops: { op: 'set'; path: string[]; value: unknown }[] = []
    for (const key of dirty) {
      const spec = fieldOf(key)
      if (spec === undefined) continue
      const value = parseValue(spec, draft[key])
      if (value === undefined) continue
      // One picker writes the pair, so both keys land in the same revision.
      if (spec.kind === 'model') {
        const pair = value as ModelSelectionPair
        ops.push(
          { op: 'set', path: ['modelProvider'], value: pair.provider },
          { op: 'set', path: ['model'], value: pair.model }
        )
        continue
      }
      ops.push({ op: 'set', path: [key], value })
    }
    if (ops.length === 0) return
    setSaving(true)
    setNotice(undefined)
    try {
      // A write that never settles would leave the bar on "saving" forever.
      const accepted = await Promise.race([
        settings.save(ops, view.revision),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('onebot: write timed out')), SAVE_TIMEOUT_MS)
        })
      ])
      if (accepted) {
        setDraft({})
        setNotice({ tone: 'ok', text: t('saved') })
      } else {
        console.warn('onebot: the host refused the configuration write', ops.map((op) => op.path.join('.')))
        setNotice({ tone: 'error', text: t('saveRefused') })
      }
    } catch (error) {
      const timedOut = error instanceof Error && error.message === 'onebot: write timed out'
      console.warn('onebot: configuration write failed', error)
      setNotice({ tone: 'error', text: timedOut ? t('saveTimeout') : t('saveFailed') })
    } finally {
      setSaving(false)
      setConfirming(false)
    }
  }

  const save = () => {
    if (saving || invalid.size > 0 || dirty.length === 0) return
    if (rebuilds) {
      setConfirming(true)
      return
    }
    void commit()
  }

  const discard = () => {
    setDraft({})
    setNotice(undefined)
    setConfirming(false)
  }

  const dirtyIn = (id: string) =>
    visibleGroups
      .find((group) => group.id === id)
      ?.fields.filter((field) => dirty.includes(field.key)).length ?? 0
  const errorIn = (id: string) =>
    visibleGroups
      .find((group) => group.id === id)
      ?.fields.filter((field) => invalid.has(field.key)).length ?? 0
  const activeGroup = visibleGroups.find((group) => group.id === tab) ?? visibleGroups[0]

  /** The save bar doubles as the only way to reach a bad field on another tab. */
  const jumpToFirstError = () => {
    const group = visibleGroups.find((candidate) =>
      candidate.fields.some((field) => invalid.has(field.key))
    )
    const field = group?.fields.find((candidate) => invalid.has(candidate.key))
    if (group === undefined || field === undefined) return
    setTab(group.id)
    setFocusTarget((previous: FocusTarget | undefined) => ({
      key: field.key,
      nonce: (previous?.nonce ?? 0) + 1
    }))
  }

  const pageRef = React.useRef(null)
  const firstTab = React.useRef(true)
  // Every tab starts at the top; landing mid-list reads as missing content.
  // page -> panelContent -> panelScroll, the only scrolling ancestor.
  React.useEffect(() => {
    if (firstTab.current) {
      firstTab.current = false
      return
    }
    pageRef.current?.parentElement?.parentElement?.scrollTo?.({ top: 0 })
  }, [tab])

  // Scroll the offending row in and focus its control after a tab switch.
  React.useEffect(() => {
    if (focusTarget === undefined) return
    const node = document.getElementById(`onebot-field-${focusTarget.key}`)
    if (node === null) return
    node.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const control = node.querySelector('input, textarea, button, select')
    if (control !== null) (control as HTMLElement).focus()
  }, [focusTarget])

  return (
    <div ref={pageRef} style={styles.page}>
      <div style={styles.headingRow}>
        <h2 style={styles.heading}>{t('title')}</h2>
        <ui.Button variant="outline" onClick={() => setSessionsOpen(true)}>
          {t('sessionAdmin')}
        </ui.Button>
      </div>

      <StatusStrip state={status} t={t} />

      {view.status === 'loading' ? <p style={styles.notice()}>{t('loading')}</p> : null}
      {view.status === 'unavailable' ? (
        <div style={styles.notice('warn')}>
          <strong style={{ display: 'block', marginBottom: 4 }}>{t('unavailableTitle')}</strong>
          {t('unavailableBody')}
        </div>
      ) : null}
      {view.status === 'ready' && !view.writable ? (
        <div style={styles.notice('warn')}>
          <strong style={{ display: 'block', marginBottom: 4 }}>{t('readOnlyTitle')}</strong>
          {t('readOnlyBody')}
        </div>
      ) : null}

      {view.status === 'ready' ? (
        <TabBar
          groups={visibleGroups}
          active={activeGroup?.id ?? ''}
          t={t}
          dirtyIn={dirtyIn}
          errorIn={errorIn}
          onSelect={setTab}
        />
      ) : null}

      {view.status === 'ready' && activeGroup !== undefined ? (
        <div
          role="tabpanel"
          id={`onebot-tabpanel-${activeGroup.id}`}
          aria-labelledby={`onebot-tab-${activeGroup.id}`}
          style={styles.tabPanel}
        >
          {activeGroup.id === 'advanced' ? (
            <p style={styles.tabHint}>{t('advancedHint')}</p>
          ) : null}
          {activeGroup.fields
            .filter((spec) => spec.kind !== 'roles' && spec.kind !== 'tools')
            .map((spec, index) => (
              <div key={spec.key} id={`onebot-field-${spec.key}`}>
                <FieldRow
                  spec={spec}
                  first={index === 0}
                  label={t(spec.key)}
                  hint={t(`${spec.key}Hint`)}
                  invalid={invalid.get(spec.key)}
                  disabled={!editable}
                  t={t}
                  value={display(spec)}
                  catalog={catalog?.ok === true ? catalog.value : undefined}
                  catalogPending={catalog === undefined}
                  catalogError={catalogFailure}
                  onChange={(next: string | boolean) => edit(spec.key, next)}
                />
              </div>
            ))}
          {activeGroup.fields.some((spec) => spec.kind === 'tools') ? (
            <ToolsPanel
              t={t}
              disabled={!editable}
              selected={toolsOf()}
              catalog={tools?.ok === true ? tools.value.tools : undefined}
              builtin={tools?.ok === true ? tools.value.builtin : undefined}
              builtinPlugin={builtinPluginTitle}
              builtinGroups={builtinGroups}
              disabledBuiltin={blockedBuiltinOf()}
              failure={toolsFailure}
              onToggle={toggleTool}
              onToggleBuiltin={toggleBuiltin}
            />
          ) : null}
          {activeGroup.id === COMMANDS_GROUP ? (
            <CommandsPanel
              t={t}
              disabled={!editable}
              rolesOf={rolesOf}
              onToggleRole={toggleRole}
            />
          ) : null}
        </div>
      ) : null}

      {view.status === 'ready' ? (
        <SessionAdmin
          t={t}
          settings={settings}
          open={sessionsOpen}
          onClose={() => setSessionsOpen(false)}
        />
      ) : null}

      {view.status === 'ready' ? (
        <div ref={dockRef} style={styles.saveDock}>
          {confirming ? (
            <div style={styles.confirm}>
              <p style={styles.confirmTitle}>{t('confirmTitle')}</p>
              <p style={styles.hint(false)}>{t('confirmBody')}</p>
              <div style={styles.confirmActions}>
                <ui.Button variant="outline" onClick={() => setConfirming(false)}>
                  {t('confirmCancel')}
                </ui.Button>
                <ui.Button variant="primary" disabled={saving} onClick={() => void commit()}>
                  {saving ? t('saving') : t('confirmOk')}
                </ui.Button>
              </div>
            </div>
          ) : (
            <div style={styles.saveBar}>
              {notice !== undefined ? (
                <p
                  style={
                    notice.tone === 'error'
                      ? { ...styles.saveBarText, color: 'var(--dsw-alias-label-error)' }
                      : styles.saveBarText
                  }
                >
                  {notice.text}
                </p>
              ) : invalid.size > 0 ? (
                <button type="button" style={styles.saveBarJump} onClick={jumpToFirstError}>
                  {t('invalidCount', { count: invalid.size })}
                </button>
              ) : (
                <p style={styles.saveBarText}>
                  {dirty.length > 0 ? t('unsaved', { count: dirty.length }) : t('noChanges')}
                </p>
              )}
              <ui.Button variant="outline" disabled={dirty.length === 0 || saving} onClick={discard}>
                {t('discard')}
              </ui.Button>
              <ui.Button
                variant="primary"
                disabled={!editable || invalid.size > 0 || dirty.length === 0 || saving}
                onClick={save}
              >
                {saving ? t('saving') : t('save')}
              </ui.Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
