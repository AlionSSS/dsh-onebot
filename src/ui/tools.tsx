import { React } from './runtime'
import { styles } from './styles'

/** One tool the settings page lists by name. */
export interface ToolOption {
  readonly name: string
  readonly description: string
}

/** One plugin-grouped list of builtin tools for the settings page. */
export interface BuiltinToolGroupOption {
  readonly title: string | undefined
  readonly tools: readonly ToolOption[]
}

/**
 * The host's global tool catalog as checkboxes. Nothing checked means every
 * global tool is denied; the adapter's builtin memory tools are listed below
 * and stay available because the mask cannot hide scoped registrations.
 */
export function ToolsPanel(props: {
  t: any
  disabled: boolean
  selected: readonly string[]
  catalog: readonly ToolOption[] | undefined
  builtin: readonly ToolOption[] | undefined
  builtinPlugin: string | undefined
  builtinGroups?: readonly BuiltinToolGroupOption[]
  disabledBuiltin: readonly string[]
  failure: string | undefined
  onToggle: (name: string, on: boolean) => void
  onToggleBuiltin: (name: string, on: boolean) => void
}) {
  const {
    t,
    disabled,
    selected,
    catalog,
    builtin,
    builtinPlugin,
    builtinGroups,
    disabledBuiltin,
    failure,
    onToggle,
    onToggleBuiltin
  } = props
  const [filter, setFilter] = React.useState('')
  const needle = filter.trim().toLowerCase()
  const known = new Set((catalog ?? []).map((tool) => tool.name))
  // A saved name the host no longer registers must still be removable.
  const missing = selected.filter((name) => !known.has(name))
  const shown = (catalog ?? []).filter(
    (tool) =>
      needle === '' ||
      tool.name.toLowerCase().includes(needle) ||
      tool.description.toLowerCase().includes(needle)
  )
  return (
    <div style={styles.tabPanel}>
      <p style={styles.tabHint}>{t('toolsNote')}</p>
      <p style={styles.toolsGroupTitle}>{t('toolsGroupGlobal')}</p>
      <p style={styles.hint(false)}>
        {selected.length === 0 ? t('toolsAll') : t('toolsCount', { count: selected.length })}
      </p>
      {catalog === undefined && failure === undefined ? (
        <p style={styles.hint(false)}>{t('toolsLoading')}</p>
      ) : null}
      {failure !== undefined ? (
        <p style={styles.hint(true)}>{t('toolsFailed', { message: failure })}</p>
      ) : null}
      {catalog !== undefined && catalog.length > 0 ? (
        <div style={styles.toolsFilter}>
          <input
            type="search"
            style={styles.input(false, disabled)}
            value={filter}
            placeholder={t('toolsFilter')}
            disabled={disabled}
            onChange={(event: any) => setFilter(event.target.value)}
          />
        </div>
      ) : null}
      {catalog !== undefined && catalog.length === 0 ? (
        <p style={styles.hint(false)}>{t('toolsUnavailable')}</p>
      ) : null}
      <div style={styles.toolList}>
        {shown.map((tool) => (
          <label
            key={tool.name}
            style={styles.toolRow}
            title={tool.description}
            aria-label={tool.name}
          >
            <input
              type="checkbox"
              style={styles.roleCheckbox}
              checked={selected.includes(tool.name)}
              disabled={disabled}
              onChange={(event: any) => onToggle(tool.name, event.target.checked)}
            />
            <span style={styles.commandText}>
              <code style={styles.code}>{tool.name}</code>
              <span style={styles.hint(false)}>{tool.description}</span>
            </span>
          </label>
        ))}
        {missing.map((name) => (
          <label key={name} style={styles.toolRow} aria-label={name}>
            <input
              type="checkbox"
              style={styles.roleCheckbox}
              checked
              disabled={disabled}
              onChange={(event: any) => onToggle(name, event.target.checked)}
            />
            <span style={styles.commandText}>
              <code style={styles.code}>{name}</code>
              <span style={styles.hint(true)}>{t('toolsMissing')}</span>
            </span>
          </label>
        ))}
        {catalog !== undefined && catalog.length > 0 && shown.length === 0 && missing.length === 0 ? (
          <p style={styles.hint(false)}>{t('toolsNoMatch')}</p>
        ) : null}
      </div>
      {(builtinGroups !== undefined && builtinGroups.length > 0
        ? builtinGroups
        : (builtin ?? []).length > 0
          ? [{ title: builtinPlugin, tools: builtin ?? [] }]
          : []
      ).map((group, groupIndex) => (
        <React.Fragment key={`${group.title ?? ''}:${groupIndex}`}>
          <p style={styles.toolsGroupTitle}>{group.title ?? t('toolsGroupBuiltin')}</p>
          <div style={styles.toolList}>
            {group.tools.map((tool) => (
              <label key={tool.name} style={styles.toolRow} title={tool.description} aria-label={tool.name}>
                <input
                  type="checkbox"
                  style={styles.roleCheckbox}
                  checked={!disabledBuiltin.includes(tool.name)}
                  disabled={disabled}
                  onChange={(event: any) => onToggleBuiltin(tool.name, event.target.checked)}
                />
                <span style={styles.commandText}>
                  <code style={styles.code}>{tool.name}</code>
                  <span style={styles.hint(false)}>{tool.description}</span>
                </span>
              </label>
            ))}
          </div>
        </React.Fragment>
      ))}
    </div>
  )
}
