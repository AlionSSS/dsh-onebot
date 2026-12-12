import { React, ui } from './runtime'
import { styles } from './styles'
import type { SettingsController } from './controller'
import type {
  OneBotSessionAdminAction,
  OneBotSessionSummary,
  OneBotTranscriptItem
} from '../conversation/session-admin'

const border = '1px solid var(--dsw-alias-border-l2)'

type ListState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly sessions: readonly OneBotSessionSummary[] }
  | { readonly phase: 'failed'; readonly message: string }

type HistoryState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed'; readonly message: string }
  | {
      readonly phase: 'ready'
      readonly items: readonly OneBotTranscriptItem[]
      readonly total: number
      readonly hasMore: boolean
      readonly nextBefore?: number
      readonly loadingEarlier?: boolean
      readonly error?: string | undefined
    }

type Notice = { readonly tone: 'ok' | 'error'; readonly text: string } | undefined

/** Which half of the conversation list the drawer shows. */
type SessionTab = 'open' | 'archived'

const local = {
  /** The open/archived switch and the refresh action share one pinned row. */
  tabs: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '0 8px',
    borderBottom: border
  } as const,
  tabList: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'stretch',
    gap: 2
  } as const,
  notice: {
    margin: 0,
    padding: '8px 14px',
    fontSize: 12,
    lineHeight: 1.5
  } as const,
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: 7,
    padding: '12px 14px',
    borderTop: border,
    fontSize: 12,
    color: 'var(--dsw-alias-label-primary)'
  } as const,
  headLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0
  } as const,
  target: {
    flex: '0 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 13,
    lineHeight: 1.4,
    fontWeight: 600
  } as const,
  robot: {
    flex: 'none',
    marginLeft: 'auto',
    fontSize: 11,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--dsw-alias-label-tertiary)'
  } as const,
  metaLine: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '2px 14px',
    fontSize: 11,
    color: 'var(--dsw-alias-label-secondary)'
  } as const,
  badge: (live: boolean) =>
    ({
      flex: 'none',
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      fontSize: 11,
      lineHeight: '17px',
      padding: '0 8px',
      borderRadius: 999,
      background: 'var(--dsw-alias-bg-module-platform)',
      color: live
        ? 'var(--dsw-alias-state-success-label)'
        : 'var(--dsw-alias-label-tertiary)'
    }) as const,
  badgeDot: (live: boolean) =>
    ({
      flex: 'none',
      width: 6,
      height: 6,
      borderRadius: 999,
      background: live
        ? 'var(--dsw-alias-state-success-primary)'
        : 'var(--dsw-alias-label-tertiary)'
    }) as const,
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
    paddingTop: 1
  } as const,
  confirm: {
    margin: '0 14px 12px',
    padding: '12px 14px',
    border,
    borderRadius: 10,
    background: 'var(--dsw-alias-bg-layer-2)',
    display: 'flex',
    flexDirection: 'column',
    gap: 8
  } as const,
  confirmTitle: {
    margin: 0,
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--dsw-alias-state-warn-label)'
  } as const,
  confirmBody: {
    margin: 0,
    fontSize: 12,
    lineHeight: 1.6,
    color: 'var(--dsw-alias-label-secondary)'
  } as const,
  confirmActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8
  } as const,
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 200,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    background: 'rgba(0, 0, 0, 0.45)'
  } as const,
  dialog: {
    display: 'flex',
    flexDirection: 'column',
    width: 'min(760px, 100%)',
    maxHeight: '85vh',
    border,
    borderRadius: 12,
    background: 'var(--dsw-alias-bg-layer-1)',
    boxShadow: '0 16px 48px rgba(0, 0, 0, 0.28)',
    overflow: 'hidden'
  } as const,
  dialogHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 12,
    padding: '14px 16px',
    borderBottom: border
  } as const,
  dialogHeadText: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 3
  } as const,
  dialogTitle: {
    margin: 0,
    fontSize: 14,
    fontWeight: 600,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap'
  } as const,
  dialogCount: {
    margin: 0,
    fontSize: 11,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-tertiary)'
  } as const,
  dialogBody: {
    flex: 1,
    minHeight: 160,
    maxHeight: '70vh',
    overflowY: 'auto',
    padding: '14px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 10
  } as const,
  transcript: {
    display: 'flex',
    flexDirection: 'column',
    gap: 14
  } as const,
  loadMore: {
    display: 'flex',
    justifyContent: 'center',
    paddingBottom: 2
  } as const,
  messageRow: (user: boolean) =>
    ({
      display: 'flex',
      alignItems: 'flex-start',
      gap: 8,
      flexDirection: user ? 'row-reverse' : 'row'
    }) as const,
  avatar: (user: boolean) =>
    ({
      flex: 'none',
      width: 24,
      height: 24,
      borderRadius: 999,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontSize: 10,
      fontWeight: 600,
      lineHeight: 1,
      background: user
        ? 'var(--dsw-alias-label-primary)'
        : 'var(--dsw-alias-bg-module-platform)',
      color: user ? 'var(--dsw-alias-bg-base)' : 'var(--dsw-alias-label-secondary)',
      border: user ? 'none' : border
    }) as const,
  bubbleWrap: (user: boolean) =>
    ({
      minWidth: 0,
      maxWidth: '82%',
      display: 'flex',
      flexDirection: 'column',
      gap: 3,
      alignItems: user ? 'flex-end' : 'flex-start'
    }) as const,
  messageMeta: (user: boolean) =>
    ({
      display: 'flex',
      flexDirection: user ? 'row-reverse' : 'row',
      gap: 8,
      fontSize: 11,
      color: user ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)'
    }) as const,
  bubble: (user: boolean) =>
    ({
      width: 'fit-content',
      maxWidth: '100%',
      padding: '8px 12px',
      borderRadius: user ? '10px 10px 2px 10px' : '10px 10px 10px 2px',
      background: user
        ? 'var(--dsw-alias-bg-module-platform)'
        : 'var(--dsw-alias-bg-layer-2)',
      border: user ? 'none' : border,
      fontSize: 12,
      lineHeight: 1.65,
      color: 'var(--dsw-alias-label-primary)',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      textAlign: 'left'
    }) as const,
  empty: {
    margin: 0,
    fontSize: 12,
    color: 'var(--dsw-alias-label-tertiary)'
  } as const
}

function formatTime(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatBytes(value: number | undefined): string {
  if (value === undefined) return '—'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function targetLabel(session: OneBotSessionSummary, t: any): string {
  if (session.kind === 'group') return t('sessionGroupLabel', { id: session.groupId ?? '' })
  if (session.kind === 'temporary')
    return t('sessionTempLabel', { id: session.userId ?? '', group: session.tempGroupId ?? '' })
  return t('sessionPrivateLabel', { id: session.userId ?? '' })
}

/** The conversation drawer and its transcript dialog, opened from the heading action. */
export function SessionAdmin(props: {
  t: any
  settings: SettingsController
  open: boolean
  onClose: () => void
}) {
  const { t, settings, open, onClose } = props
  const [list, setList] = React.useState({ phase: 'loading' } as ListState)
  const [viewing, setViewing] = React.useState(undefined as string | undefined)
  const [history, setHistory] = React.useState(undefined as HistoryState | undefined)
  const [confirm, setConfirm] = React.useState(
    undefined as { readonly id: string; readonly action: OneBotSessionAdminAction } | undefined
  )
  const [busy, setBusy] = React.useState(false)
  const [notice, setNotice] = React.useState(undefined as Notice)
  const [tab, setTab] = React.useState('open' as SessionTab)
  const tabRefs = React.useRef({} as Record<string, HTMLButtonElement | null>)
  const historyToken = React.useRef(0)
  const bodyRef = React.useRef(null)
  // Only a fresh dialog load jumps to the newest message; "load earlier" keeps
  // the reader where they are.
  const scrollToBottom = React.useRef(false)

  const refresh = async () => {
    setList({ phase: 'loading' })
    const result = await settings.sessions()
    setList(
      result.ok
        ? { phase: 'ready', sessions: result.value.sessions }
        : { phase: 'failed', message: result.message }
    )
  }

  React.useEffect(() => {
    if (open) void refresh()
    // The first open is the fetch trigger; later refreshes are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings])

  // Escape closes the drawer; the transcript dialog handles its own Escape above.
  React.useEffect(() => {
    if (!open || viewing !== undefined) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, viewing, onClose])

  // Escape closes the transcript dialog, matching the backdrop click.
  React.useEffect(() => {
    if (viewing === undefined) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        historyToken.current += 1
        setViewing(undefined)
        setHistory(undefined)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [viewing])

  const closeDetail = () => {
    scrollToBottom.current = false
    historyToken.current += 1
    setViewing(undefined)
    setHistory(undefined)
  }

  // A freshly opened dialog starts at its newest message, not at the top.
  React.useLayoutEffect(() => {
    if (history === undefined || history.phase !== 'ready' || !scrollToBottom.current) return
    scrollToBottom.current = false
    const node = bodyRef.current
    if (node !== null) node.scrollTop = node.scrollHeight
  }, [history])

  const loadHistory = async (id: string) => {
    const token = historyToken.current + 1
    historyToken.current = token
    scrollToBottom.current = true
    setViewing(id)
    setHistory({ phase: 'loading' })
    const result = await settings.history(id)
    if (historyToken.current !== token) return
    setHistory(
      result.ok
        ? {
            phase: 'ready',
            items: result.value.items,
            total: result.value.total,
            hasMore: result.value.hasMore,
            ...(result.value.nextBefore === undefined ? {} : { nextBefore: result.value.nextBefore })
          }
        : { phase: 'failed', message: result.message }
    )
  }

  const loadEarlier = async () => {
    if (viewing === undefined || history === undefined || history.phase !== 'ready') return
    if (history.nextBefore === undefined || history.loadingEarlier === true) return
    const token = historyToken.current
    const current = history
    setHistory({ ...current, loadingEarlier: true, error: undefined })
    const result = await settings.history(viewing, current.nextBefore)
    if (historyToken.current !== token) return
    if (!result.ok) {
      setHistory({ ...current, loadingEarlier: false, error: result.message })
      return
    }
    setHistory({
      phase: 'ready',
      items: [...result.value.items, ...current.items],
      total: current.total,
      hasMore: result.value.hasMore,
      loadingEarlier: false,
      ...(result.value.nextBefore === undefined ? {} : { nextBefore: result.value.nextBefore })
    })
  }

  const apply = async () => {
    if (confirm === undefined || busy) return
    const pending = confirm
    setBusy(true)
    setNotice(undefined)
    const result = await settings.sessionAction(pending.id, pending.action)
    setBusy(false)
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.message })
      return
    }
    setConfirm(undefined)
    setNotice({ tone: 'ok', text: t('sessionNewDone') })
    await refresh()
  }

  const allSessions: readonly OneBotSessionSummary[] =
    list.phase === 'ready' ? list.sessions : []
  // Archived conversations live on their own tab instead of the main list.
  const openSessions = allSessions.filter((session: OneBotSessionSummary) => !session.archived)
  const archivedSessions = allSessions.filter((session: OneBotSessionSummary) => session.archived)
  const sessions: readonly OneBotSessionSummary[] =
    tab === 'archived' ? archivedSessions : openSessions
  const tabs: readonly {
    readonly id: SessionTab
    readonly label: string
    readonly count: number
  }[] = [
    { id: 'open', label: t('sessionTabOpen'), count: openSessions.length },
    { id: 'archived', label: t('sessionTabArchived'), count: archivedSessions.length }
  ]
  const selectTab = (id: SessionTab) => {
    setTab(id)
    setNotice(undefined)
  }
  const moveTab = (event: any) => {
    const index = tabs.findIndex((spec) => spec.id === tab)
    let next: number | undefined
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    if (next === undefined) return
    event.preventDefault()
    selectTab(tabs[next].id)
    tabRefs.current[tabs[next].id]?.focus()
  }
  const viewingSession: OneBotSessionSummary | undefined =
    viewing === undefined
      ? undefined
      : allSessions.find((session: OneBotSessionSummary) => session.id === viewing)
  const viewingTitle =
    viewingSession === undefined ? (viewing ?? '') : targetLabel(viewingSession, t)
  const pendingSession =
    confirm === undefined
      ? undefined
      : allSessions.find((session: OneBotSessionSummary) => session.id === confirm.id)
  const pendingTarget =
    pendingSession === undefined ? (confirm?.id ?? '') : targetLabel(pendingSession, t)

  if (!open) return null

  return (
    <>
      <div style={styles.drawerScrim} onMouseDown={onClose} />
      <aside style={styles.drawer} role="dialog" aria-modal="true" aria-label={t('sessionAdmin')}>
        <header style={styles.drawerHeader}>
          <h3 style={styles.drawerTitle}>{t('sessionAdmin')}</h3>
          <ui.Button variant="outline" onClick={onClose}>
            {t('sessionClose')}
          </ui.Button>
        </header>
        <div style={local.tabs}>
          <div
            role="tablist"
            aria-label={t('sessionAdmin')}
            style={local.tabList}
            onKeyDown={moveTab}
          >
            {tabs.map((spec) => {
              const active = spec.id === tab
              return (
                <button
                  key={spec.id}
                  ref={(node: HTMLButtonElement | null) => {
                    tabRefs.current[spec.id] = node
                  }}
                  type="button"
                  role="tab"
                  id={`onebot-session-tab-${spec.id}`}
                  aria-selected={active}
                  aria-controls="onebot-session-panel"
                  tabIndex={active ? 0 : -1}
                  style={styles.tab(active)}
                  onClick={() => selectTab(spec.id)}
                >
                  {spec.label}
                  {list.phase === 'ready' ? (
                    <span style={styles.tabBadge(false)}>{spec.count}</span>
                  ) : null}
                </button>
              )
            })}
          </div>
          <ui.Button variant="outline" disabled={busy} onClick={() => void refresh()}>
            {t('sessionRefresh')}
          </ui.Button>
        </div>
        <div
          id="onebot-session-panel"
          role="tabpanel"
          aria-labelledby={`onebot-session-tab-${tab}`}
          style={styles.drawerBody}
        >
            {notice === undefined ? null : (
              <p
                style={
                  notice.tone === 'error'
                    ? { ...local.notice, color: 'var(--dsw-alias-label-error)' }
                    : { ...local.notice, color: 'var(--dsw-alias-label-secondary)' }
                }
              >
                {notice.text}
              </p>
            )}
            {list.phase === 'loading' ? <p style={local.empty}>{t('sessionLoading')}</p> : null}
            {list.phase === 'failed' ? (
              <p style={{ ...local.empty, color: 'var(--dsw-alias-label-error)' }}>
                {t('sessionLoadFailed', { message: list.message })}
              </p>
            ) : null}
            {list.phase === 'ready' && sessions.length === 0 ? (
              <p style={local.empty}>
                {tab === 'archived' ? t('sessionEmptyArchived') : t('sessionEmpty')}
              </p>
            ) : null}
            {sessions.map((session: OneBotSessionSummary) => (
              <div key={session.id}>
                <div style={local.row}>
                  <div style={local.headLine}>
                    <span style={local.target} title={targetLabel(session, t)}>
                      {targetLabel(session, t)}
                    </span>
                    <span style={local.badge(session.live)}>
                      <span style={local.badgeDot(session.live)} />
                      {session.archived
                        ? t('sessionArchived')
                        : session.live
                          ? t('sessionLive')
                          : t('sessionStored')}
                    </span>
                    <span style={local.robot}>
                      {t('sessionBotId')} {session.selfId}
                    </span>
                  </div>
                  <div style={local.metaLine}>
                    <span>
                      {t('sessionCreated')} {formatTime(session.createdAt)}
                    </span>
                    <span>
                      {t('sessionSize')} {formatBytes(session.sizeBytes)}
                    </span>
                  </div>
                  <div style={local.actions}>
                    <ui.Button variant="outline" onClick={() => void loadHistory(session.id)}>
                      {t('sessionView')}
                    </ui.Button>
                    {!session.archived ? (
                      <ui.Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setNotice(undefined)
                          setConfirm({ id: session.id, action: 'new' })
                        }}
                      >
                        {t('sessionNew')}
                      </ui.Button>
                    ) : null}
                  </div>
                </div>
                {confirm?.id === session.id ? (
                  <div style={local.confirm}>
                    <p style={local.confirmTitle}>{t('sessionConfirmNewTitle')}</p>
                    <p style={local.confirmBody}>
                      {t('sessionConfirmNewBody', { target: pendingTarget })}
                    </p>
                    <div style={local.confirmActions}>
                      <ui.Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => setConfirm(undefined)}
                      >
                        {t('confirmCancel')}
                      </ui.Button>
                      <ui.Button variant="primary" disabled={busy} onClick={() => void apply()}>
                        {busy ? t('saving') : t('confirmOk')}
                      </ui.Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
        </div>
      </aside>

      {viewing === undefined || history === undefined ? null : (
        <div
          style={local.overlay}
          onMouseDown={(event: any) => {
            if (event.target === event.currentTarget) closeDetail()
          }}
        >
          <div style={local.dialog} role="dialog" aria-modal="true" aria-label={viewingTitle}>
            <div style={local.dialogHeader}>
              <div style={local.dialogHeadText}>
                <p style={local.dialogTitle} title={viewingTitle}>
                  {viewingTitle}
                </p>
                {history.phase === 'ready' ? (
                  <p style={local.dialogCount}>
                    {t('sessionHistoryCount', { count: history.total })}
                  </p>
                ) : null}
              </div>
              <ui.Button variant="outline" onClick={closeDetail}>
                {t('sessionClose')}
              </ui.Button>
            </div>
            <div style={local.dialogBody} ref={bodyRef}>
              {history.phase === 'loading' ? (
                <p style={local.empty}>{t('sessionLoading')}</p>
              ) : null}
              {history.phase === 'failed' ? (
                <p style={{ ...local.empty, color: 'var(--dsw-alias-label-error)' }}>
                  {t('sessionHistoryFailed', { message: history.message })}
                </p>
              ) : null}
              {history.phase === 'ready' && history.items.length === 0 ? (
                <p style={local.empty}>{t('sessionNoHistory')}</p>
              ) : null}
              {history.phase === 'ready' && history.items.length > 0 ? (
                <>
                  {history.error === undefined ? null : (
                    <p style={{ ...local.empty, color: 'var(--dsw-alias-label-error)' }}>
                      {t('sessionHistoryFailed', { message: history.error })}
                    </p>
                  )}
                  {history.hasMore ? (
                    <div style={local.loadMore}>
                      <ui.Button
                        variant="outline"
                        disabled={history.loadingEarlier === true}
                        onClick={() => void loadEarlier()}
                      >
                        {history.loadingEarlier === true
                          ? t('sessionLoading')
                          : t('sessionLoadEarlier')}
                      </ui.Button>
                    </div>
                  ) : null}
                  <div style={local.transcript}>
                    {history.items.map((item: OneBotTranscriptItem) => {
                      const user = item.role === 'user'
                      return (
                        <div key={item.seq} style={local.messageRow(user)}>
                          <div style={local.avatar(user)}>{user ? 'U' : 'AI'}</div>
                          <div style={local.bubbleWrap(user)}>
                            <div style={local.messageMeta(user)}>
                              <strong>
                                {t(user ? 'sessionRoleUser' : 'sessionRoleAssistant')}
                              </strong>
                              <span>{formatTime(item.time)}</span>
                            </div>
                            <div style={local.bubble(user)}>{item.text}</div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
