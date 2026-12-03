import { React } from './runtime'
import { COMMAND_ROLES } from '../config/fields'
import { styles } from './styles'

/** Adapter-owned commands, each with the configuration key holding its roles. */
const COMMANDS = [
  { usage: '/reset', hint: 'commandResetHint', key: 'commandResetRoles' },
  { usage: '/new', hint: 'commandNewHint', key: 'commandNewRoles' }
] as const

/** Locale keys for one role checkbox. */
const ROLE_COPY: Readonly<Record<string, { readonly label: string; readonly hint: string }>> = {
  owner: { label: 'roleOwner', hint: 'roleOwnerHint' },
  admin: { label: 'roleAdmin', hint: 'roleAdminHint' },
  systemAdmin: { label: 'roleSystemAdmin', hint: 'roleSystemAdminHint' }
}

/** Read-only command reference with one role checkbox set per command. */
export function CommandsPanel(props: {
  t: any
  disabled: boolean
  rolesOf: (key: string) => readonly string[]
  onToggleRole: (key: string, role: string, on: boolean) => void
}) {
  const { t, disabled, rolesOf, onToggleRole } = props
  return (
    <div style={styles.tabPanel}>
      <p style={styles.tabHint}>{t('commandsNote')}</p>
      {COMMANDS.map((command) => {
        const roles = rolesOf(command.key)
        return (
          <div key={command.usage} style={styles.commandRow}>
            <div style={styles.commandText}>
              <code style={styles.code}>{command.usage}</code>
              <span style={styles.hint(false)}>{t(command.hint)}</span>
            </div>
            <div style={styles.roleGroup}>
              {COMMAND_ROLES.map((role) => {
                const copy = ROLE_COPY[role]
                return (
                  <label
                    key={role}
                    style={styles.roleOption}
                    title={t(copy.hint)}
                    aria-label={t(copy.hint)}
                  >
                    <input
                      type="checkbox"
                      style={styles.roleCheckbox}
                      checked={roles.includes(role)}
                      disabled={disabled}
                      onChange={(event: any) =>
                        onToggleRole(command.key, role, event.target.checked)
                      }
                    />
                    {t(copy.label)}
                  </label>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
