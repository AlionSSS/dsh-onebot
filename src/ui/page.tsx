import { React, ui } from './runtime'
import { FieldRow } from './fields'
import { StatusStrip, type StatusState } from './status'
import { changed, fieldOf, formatValue, groups, isConnectionField, parseValue } from '../field-schema'
import { styles } from './styles'
import type { SettingsController } from './controller'

/** How often the strip re-reads the host while the page is visible. */
const POLL_MS = 3000

type Draft = Record<string, string | boolean>

type Notice = { readonly tone: 'ok' | 'error'; readonly text: string } | undefined

/** The OneBot settings section: live status on top, four editable groups below. */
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
  const invalid = new Map<string, string>()
  const dirty: string[] = []
  for (const key of Object.keys(draft)) {
    const spec = fieldOf(key)
    if (spec === undefined) continue
    if (parseValue(spec, draft[key]) === undefined) {
      invalid.set(
        key,
        spec.kind === 'number'
          ? spec.max === undefined
            ? t('invalidNumber', { min: spec.min ?? 0 })
            : t('invalidRange', { min: spec.min ?? 0, max: spec.max })
          : t('invalidEmpty')
      )
      continue
    }
    if (changed(spec, draft[key], values[key])) dirty.push(key)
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
      if (value !== undefined) ops.push({ op: 'set', path: [key], value })
    }
    if (ops.length === 0) return
    setSaving(true)
    setNotice(undefined)
    try {
      const accepted = await settings.save(ops, view.revision)
      if (accepted) {
        setDraft({})
        setNotice({ tone: 'ok', text: t('saved') })
      } else {
        setNotice({ tone: 'error', text: t('saveFailed') })
      }
    } catch {
      setNotice({ tone: 'error', text: t('saveFailed') })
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
    groups.find((group) => group.id === id)?.fields.filter((field) => dirty.includes(field.key)).length ?? 0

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
        ? groups.map((group) => {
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
                        hint={t(`${spec.key}Hint`)}
                        invalid={invalid.get(spec.key)}
                        disabled={!editable}
                        t={t}
                        value={
                          Object.hasOwn(draft, spec.key)
                            ? draft[spec.key]
                            : formatValue(spec, values[spec.key])
                        }
                        onChange={(next: string | boolean) => edit(spec.key, next)}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            )
          })
        : null}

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
      ) : null}

      {view.status === 'ready' ? (
        <div style={styles.saveBar}>
          <p
            style={
              notice?.tone === 'error'
                ? { ...styles.saveBarText, color: 'var(--dsw-alias-label-error)' }
                : styles.saveBarText
            }
          >
            {notice === undefined
              ? dirty.length > 0
                ? t('unsaved', { count: dirty.length })
                : ''
              : notice.text}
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
      ) : null}
    </div>
  )
}
