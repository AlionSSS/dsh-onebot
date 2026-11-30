import { React, ui } from './runtime'
import { FieldRow } from './fields'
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
} from '../field-schema'
import { styles } from './styles'
import type { ModelCatalogResult, SettingsController } from './controller'

/** How often the strip re-reads the host while the page is visible. */
const POLL_MS = 3000

/** A write that has not settled by now is reported instead of spinning forever. */
const SAVE_TIMEOUT_MS = 15000

type Draft = Record<string, string | boolean>

type Notice = { readonly tone: 'ok' | 'error'; readonly text: string } | undefined

/** The OneBot settings section: live status on top, five editable groups below. */
export function OneBotSettingsPage(props: { t: any; settings: SettingsController }) {
  const { t, settings } = props
  const view = React.useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot
  )
  const [draft, setDraft] = React.useState({} as Draft)
  const [expanded, setExpanded] = React.useState({ connection: true } as Record<string, boolean>)
  const [confirming, setConfirming] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [notice, setNotice] = React.useState(undefined as Notice)
  const [status, setStatus] = React.useState({ phase: 'loading' } as StatusState)
  const [catalog, setCatalog] = React.useState(undefined as ModelCatalogResult | undefined)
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
  const capabilities = status.value?.capabilities
  /**
   * A row whose optional capability is missing stays visible but frozen: the
   * explanation is in its hint, and there is nothing the reader can do here.
   * Until the first status poll lands the row is simply editable.
   */
  const available = (spec: FieldSpec) =>
    spec.requires === undefined ||
    capabilities === undefined ||
    capabilities[spec.requires] !== false
  const catalogFailure =
    catalog !== undefined && !catalog.ok
      ? t('modelCatalogFailed', { message: catalog.message })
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
    if (!available(spec)) continue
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

  return (
    <div style={styles.page}>
      <div>
        <h2 style={styles.heading}>{t('title')}</h2>
        <p style={styles.intro}>{t('intro')}</p>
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

      {view.status === 'ready'
        ? visibleGroups.map((group) => {
            const open = expanded[group.id] === true
            const pending = dirtyIn(group.id)
            return (
              <section key={group.id} style={styles.card}>
                <button
                  type="button"
                  style={styles.groupHeader}
                  aria-expanded={open}
                  onClick={() =>
                    setExpanded((previous: Record<string, boolean>) => ({
                      ...previous,
                      [group.id]: !open
                    }))
                  }
                >
                  <span style={styles.groupTitle}>{t(group.id)}</span>
                  {pending === 0 ? null : (
                    <span style={styles.groupCount}>
                      {t('unsaved', { count: pending })}
                    </span>
                  )}
                  <span style={styles.chevron(open)}>
                    <ui.IconChevronDownOutlineRegular />
                  </span>
                </button>
                {open ? (
                  <div style={styles.groupBody}>
                    {group.fields.map((spec, index) => (
                      <FieldRow
                        key={spec.key}
                        spec={spec}
                        first={index === 0}
                        label={t(spec.key)}
                        hint={
                          available(spec)
                            ? t(`${spec.key}Hint`)
                            : t('capabilityUnavailable')
                        }
                        invalid={invalid.get(spec.key)}
                        disabled={!editable || !available(spec)}
                        t={t}
                        value={display(spec)}
                        catalog={catalog?.ok === true ? catalog.value : undefined}
                        catalogPending={catalog === undefined}
                        catalogError={catalogFailure}
                        onChange={(next: string | boolean) => edit(spec.key, next)}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            )
          })
        : null}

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
              <p
                style={
                  notice?.tone === 'error'
                    ? { ...styles.saveBarText, color: 'var(--dsw-alias-label-error)' }
                    : styles.saveBarText
                }
              >
                {notice !== undefined
                  ? notice.text
                  : dirty.length > 0
                    ? t('unsaved', { count: dirty.length })
                    : t('noChanges')}
              </p>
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
