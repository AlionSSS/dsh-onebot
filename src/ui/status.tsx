import { React } from './runtime'
import { optionKey } from '../config/field-schema'
import { styles } from './styles'
import type { Translate } from './fields'
import type { StatusView } from './controller'

/** What the strip shows: still loading, a snapshot, or why the last poll failed. */
export interface StatusState {
  readonly phase: 'loading' | 'ready' | 'failed'
  readonly value?: StatusView
  readonly message?: string
}

const stateColor: Readonly<Record<string, string>> = {
  open: 'var(--dsw-alias-state-success-primary)',
  connecting: 'var(--dsw-alias-state-warn-primary)',
  reconnecting: 'var(--dsw-alias-state-warn-primary)',
  idle: 'var(--dsw-alias-state-business-primary)',
  closed: 'var(--dsw-alias-state-error-primary)'
}

/** Compact duration for "connected for" copy. */
function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** A read-only pair in the strip. Interaction lives on the heading action, not here. */
function Cell(props: { label: string; value: any }) {
  return (
    <span style={styles.statusCell}>
      <span style={styles.statusKey}>{props.label}</span>
      <span style={styles.statusValue}>{props.value}</span>
    </span>
  )
}

/** The always-visible live status band above the groups. */
export function StatusStrip(props: { state: StatusState; t: Translate }) {
  const { t } = props
  const view = props.state.value
  if (props.state.phase === 'failed')
    return (
      <div style={styles.statusStrip}>
        <Cell label={t('statusTitle')} value={t('unknown')} />
        <p style={styles.notice('error')}>{props.state.message}</p>
      </div>
    )
  if (view === undefined)
    return (
      <div style={styles.statusStrip}>
        <Cell label={t('statusTitle')} value={t('loading')} />
      </div>
    )
  return (
    <div style={styles.statusStrip}>
      <Cell
        label={t('statusTitle')}
        value={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span style={styles.dot(stateColor[view.state] ?? 'var(--dsw-alias-label-tertiary)')} />
            {t(`state${view.state.charAt(0).toUpperCase()}${view.state.slice(1)}`)}
            {view.connectedAt === undefined ? null : (
              <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontWeight: 400 }}>
                · {duration(Date.now() - view.connectedAt)}
              </span>
            )}
          </span>
        }
      />
      <Cell label={t('statusTransport')} value={t(optionKey(view.transport))} />
      <Cell label={t('statusSelfId')} value={view.selfId ?? t('unknown')} />
      <Cell label={t('statusSessions')} value={String(view.sessions)} />
      <Cell
        label={t('statusContext')}
        value={t('contextValue', {
          groups: view.groupContextGroups,
          messages: view.groupContextMessages
        })}
      />
      <Cell label={t('statusVersion')} value={view.version} />
      {view.lastError === null ? null : (
        <p style={styles.notice('error')}>
          {t('statusError')}: {view.lastError.message} ·{' '}
          {new Date(view.lastError.at).toLocaleTimeString()}
        </p>
      )}
    </div>
  )
}
