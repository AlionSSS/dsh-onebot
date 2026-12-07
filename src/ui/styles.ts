/** Shared inline styles, expressed in the shell's design tokens. */

const border = '1px solid var(--dsw-alias-border-l2)'

/**
 * The shell's own control surface: a filled 36px block with no border, as used
 * by every select in DSH's settings pages. Controls beside a label use this so
 * they read as one family; free-text fields keep the bordered input below.
 */
const controlFill = {
  boxSizing: 'border-box',
  height: 36,
  border: 'none',
  borderRadius: 'var(--dsw-radius-md)',
  background: 'var(--dsw-alias-bg-module-platform)',
  color: 'var(--dsw-alias-label-primary)',
  font: 'inherit',
  fontSize: 13,
  lineHeight: '22px'
} as const

export const styles = {
  /** The main-column page frame: full height, its own scroll viewport. */
  panel: {
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    background: 'var(--dsw-alias-bg-base)'
  } as const,
  panelScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto'
  } as const,
  /**
   * Matches the Plugins and Automation pages: a centred 960px column. It is a
   * column flex box with a full-height floor so the save dock can be pinned to
   * the bottom even when the active tab holds only a few rows.
   */
  panelContent: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: '100%',
    boxSizing: 'border-box',
    maxWidth: 960,
    margin: '0 auto',
    padding: '28px 24px 48px'
  } as const,
  page: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 16,
    paddingBottom: 24
  } as const,
  headingRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  } as const,
  heading: {
    margin: 0,
    fontSize: 18,
    fontWeight: 600,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-label-primary)'
  } as const,
  notice: (tone: 'error' | 'warn' | 'muted' = 'muted') =>
    ({
      margin: 0,
      padding: '10px 12px',
      border,
      borderRadius: 10,
      fontSize: 12,
      lineHeight: 1.6,
      background: 'var(--dsw-alias-bg-layer-2)',
      color:
        tone === 'error'
          ? 'var(--dsw-alias-label-error)'
          : tone === 'warn'
            ? 'var(--dsw-alias-state-warn-label)'
            : 'var(--dsw-alias-label-secondary)'
    }) as const,
  /** The group strip: underline tabs, scrollable when the window is narrow. */
  tabBar: {
    display: 'flex',
    alignItems: 'stretch',
    gap: 2,
    borderBottom: border,
    overflowX: 'auto',
    scrollbarWidth: 'none'
  } as const,
  tab: (active: boolean) =>
    ({
      appearance: 'none',
      flex: 'none',
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      height: 40,
      padding: '0 12px',
      border: 0,
      borderBottom: `2px solid ${active ? 'var(--dsw-alias-state-business-primary)' : 'transparent'}`,
      marginBottom: -1,
      background: 'none',
      font: 'inherit',
      fontSize: 13,
      fontWeight: active ? 600 : 500,
      whiteSpace: 'nowrap',
      color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
      cursor: 'pointer',
      transition: 'color .12s'
    }) as const,
  tabBadge: (error: boolean) =>
    ({
      fontSize: 11,
      lineHeight: '17px',
      minWidth: 17,
      padding: '0 5px',
      borderRadius: 999,
      textAlign: 'center',
      background: error
        ? 'var(--dsw-alias-state-error-primary)'
        : 'var(--dsw-alias-bg-module-platform)',
      color: error ? 'var(--dsw-alias-bg-base)' : 'var(--dsw-alias-label-tertiary)'
    }) as const,
  /** The active group body: no card, rows keep their own hairline rules. */
  tabPanel: {
    display: 'flex',
    flexDirection: 'column',
    paddingTop: 2
  } as const,
  tabHint: {
    margin: '0 0 4px',
    fontSize: 12,
    lineHeight: 1.6,
    color: 'var(--dsw-alias-label-tertiary)'
  } as const,
  /** Conversation drawer, opened from the live-session cell in the status strip. */
  drawerScrim: {
    position: 'fixed',
    inset: 0,
    zIndex: 100,
    background: 'rgba(0, 0, 0, 0.28)'
  } as const,
  drawer: {
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: 101,
    width: 'min(100%, 440px)',
    display: 'flex',
    flexDirection: 'column',
    borderLeft: border,
    background: 'var(--dsw-alias-bg-layer-1)',
    boxShadow: '-16px 0 40px rgba(0, 0, 0, 0.18)'
  } as const,
  drawerHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '12px 16px',
    borderBottom: border
  } as const,
  drawerTitle: {
    flex: 1,
    margin: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 14,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)'
  } as const,
  drawerBody: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column'
  } as const,
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '14px 0',
    borderTop: '1px solid var(--dsw-alias-border-l2)'
  } as const,
  fieldFirst: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '14px 0'
  } as const,
  fieldSwitch: {
    display: 'flex',
    alignItems: 'center',
    gap: 16,
    padding: '14px 0',
    borderTop: '1px solid var(--dsw-alias-border-l2)'
  } as const,
  fieldSwitchFirst: {
    display: 'flex',
    alignItems: 'center',
    gap: 16,
    padding: '14px 0'
  } as const,
  rowInline: {
    display: 'flex',
    alignItems: 'center',
    gap: 16,
    padding: '14px 0',
    borderTop: '1px solid var(--dsw-alias-border-l2)'
  } as const,
  rowInlineFirst: {
    display: 'flex',
    alignItems: 'center',
    gap: 16,
    padding: '14px 0'
  } as const,
  rowText: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 4
  } as const,
  rowControl: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    maxWidth: 280
  } as const,
  menuTrigger: {
    ...controlFill,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 12,
    maxWidth: 280,
    padding: '0 14px',
    cursor: 'pointer'
  } as const,
  controlInput: (width: number, invalid: boolean, disabled: boolean) =>
    ({
      ...controlFill,
      width,
      padding: '0 12px',
      border: invalid ? '1px solid var(--dsw-alias-label-error)' : 'none',
      cursor: disabled ? 'default' : 'text',
      opacity: disabled ? 0.6 : 1
    }) as const,
  label: {
    fontSize: 13,
    fontWeight: 500,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-primary)'
  } as const,
  hint: (invalid: boolean) =>
    ({
      margin: 0,
      fontSize: 12,
      lineHeight: 1.5,
      color: invalid ? 'var(--dsw-alias-label-error)' : 'var(--dsw-alias-label-tertiary)'
    }) as const,
  input: (invalid: boolean, disabled: boolean) =>
    ({
      boxSizing: 'border-box',
      width: '100%',
      minHeight: 34,
      border: `1px solid ${invalid ? 'var(--dsw-alias-label-error)' : 'var(--dsw-alias-border-l2)'}`,
      borderRadius: 8,
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      fontSize: 13,
      lineHeight: 1.5,
      padding: '7px 12px',
      resize: 'vertical',
      opacity: disabled ? 0.6 : 1
    }) as const,
  secretField: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center'
  } as const,
  secretToggle: {
    position: 'absolute',
    top: '50%',
    right: 4,
    transform: 'translateY(-50%)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 28,
    height: 28,
    padding: 0,
    border: 0,
    borderRadius: 6,
    background: 'none',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer'
  } as const,
  select: {
    appearance: 'none',
    minWidth: 160,
    padding: '7px 12px',
    border,
    borderRadius: 8,
    background: 'var(--dsw-alias-bg-layer-2)',
    color: 'var(--dsw-alias-label-primary)',
    font: 'inherit',
    fontSize: 13,
    cursor: 'pointer'
  } as const,
  truncate: {
    display: 'inline-block',
    maxWidth: 200,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    verticalAlign: 'bottom'
  } as const,
  statusStrip: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '12px 16px',
    padding: '12px 14px',
    border,
    borderRadius: 12,
    background: 'var(--dsw-alias-bg-layer-2)'
  } as const,
  statusCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0
  } as const,
  statusKey: {
    fontSize: 11,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-label-tertiary)'
  } as const,
  statusValue: {
    fontSize: 13,
    lineHeight: 1.5,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-primary)'
  } as const,
  dot: (color: string) =>
    ({
      width: 8,
      height: 8,
      flex: 'none',
      borderRadius: 999,
      background: color
    }) as const,
  saveDock: {
    position: 'sticky',
    bottom: 0,
    zIndex: 2,
    marginTop: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    paddingTop: 8,
    background: 'var(--dsw-alias-bg-base)'
  } as const,
  saveBar: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '12px 0 4px',
    borderTop: '1px solid var(--dsw-alias-border-l2)'
  } as const,
  saveBarText: {
    flex: 1,
    margin: 0,
    fontSize: 12,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-tertiary)'
  } as const,
  /** The error-state copy doubles as a jump to the tab holding the bad field. */
  saveBarJump: {
    flex: 1,
    margin: 0,
    padding: 0,
    border: 0,
    background: 'none',
    font: 'inherit',
    fontSize: 12,
    lineHeight: 1.5,
    textAlign: 'left',
    color: 'var(--dsw-alias-label-error)',
    textDecoration: 'underline',
    cursor: 'pointer'
  } as const,
  confirm: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '12px 14px',
    border: '1px solid var(--dsw-alias-state-warn-primary)',
    borderRadius: 10,
    background: 'var(--dsw-alias-bg-layer-2)'
  } as const,
  confirmTitle: {
    margin: 0,
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--dsw-alias-state-warn-label)'
  } as const,
  confirmActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8
  } as const,
  /** One read-only command entry: text on the left, role checkboxes on the right. */
  commandRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: '10px 0',
    borderBottom: border
  } as const,
  commandText: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2
  } as const,
  roleGroup: {
    flex: 'none',
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: '4px 10px'
  } as const,
  roleOption: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: 12,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-secondary)',
    cursor: 'pointer',
    whiteSpace: 'nowrap'
  } as const,
  roleCheckbox: {
    width: 14,
    height: 14,
    margin: 0,
    accentColor: 'var(--dsw-alias-state-business-primary)',
    cursor: 'inherit'
  } as const,
  code: {
    display: 'block',
    padding: '6px 8px',
    borderRadius: 6,
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
    fontSize: 12,
    overflowWrap: 'anywhere'
  } as const,
  /** Tool picker: a searchable, scrollable checkbox list under its row. */
  toolsFilter: {
    margin: '4px 0 8px'
  } as const,
  toolsGroupTitle: {
    margin: '12px 0 4px',
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)'
  } as const,
  toolList: {
    display: 'flex',
    flexDirection: 'column',
    maxHeight: 360,
    overflowY: 'auto',
    borderTop: border
  } as const,
  toolRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 10,
    padding: '8px 0',
    borderBottom: border,
    cursor: 'pointer'
  } as const
}
