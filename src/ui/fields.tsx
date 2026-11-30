import { React, ui } from './runtime'
import { optionKey, type FieldSpec } from '../field-schema'
import { styles } from './styles'

/** Copy lookup bound by the renderer. */
export type Translate = (key: string, params?: Record<string, string | number>) => string

/** Props every row shares. */
export interface FieldRowProps {
  readonly spec: FieldSpec
  readonly label: string
  readonly hint: string
  readonly invalid: string | undefined
  readonly disabled: boolean
  readonly first: boolean
  readonly value: string | boolean
  readonly t: Translate
  readonly onChange: (next: string | boolean) => void
}

function EnumControl(props: {
  spec: FieldSpec
  value: string
  disabled: boolean
  t: Translate
  onChange: (next: string) => void
}) {
  const [open, setOpen] = React.useState(false)
  const ids = props.spec.options ?? []
  return (
    <ui.Menu
      open={open}
      onClose={() => setOpen(false)}
      items={ids.map((id: string) => ({ id, label: props.t(optionKey(id)) }))}
      selectedId={props.value}
      onSelect={(id: string) => {
        props.onChange(id)
        setOpen(false)
      }}
      align="start"
      portal
      anchor={
        <ui.Button
          variant="toolbar"
          disabled={props.disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {props.t(optionKey(props.value))}
          <span style={{ display: 'inline-flex', marginLeft: 6, transform: open ? 'rotate(180deg)' : 'none' }}>
            <ui.IconChevronDownOutlineRegular />
          </span>
        </ui.Button>
      }
    />
  )
}

/** Render one configuration row: label, control, and the hint under it. */
export function FieldRow(props: FieldRowProps) {
  const { spec, disabled, invalid } = props
  const [revealed, setRevealed] = React.useState(false)
  if (spec.kind === 'boolean') {
    return (
      <div style={props.first ? styles.fieldSwitchFirst : styles.fieldSwitch}>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={styles.label}>{props.label}</span>
          <span style={styles.hint(false)}>{props.hint}</span>
        </span>
        <ui.Switch
          checked={props.value === true}
          label={props.label}
          disabled={disabled}
          onChange={(next: boolean) => props.onChange(next)}
        />
      </div>
    )
  }
  const secret = spec.secret === true
  const control = (
    <input
      type={secret && !revealed ? 'password' : spec.kind === 'number' ? 'number' : 'text'}
      min={spec.kind === 'number' ? (spec.min ?? 0) : undefined}
      step={spec.kind === 'number' ? 1 : undefined}
      autoComplete={secret ? 'new-password' : undefined}
      spellCheck={false}
      aria-label={props.label}
      value={String(props.value)}
      disabled={disabled}
      aria-invalid={invalid !== undefined}
      onChange={(event: any) => props.onChange(event.target.value)}
      style={
        secret
          ? { ...styles.input(invalid !== undefined, disabled), paddingRight: 36 }
          : styles.input(invalid !== undefined, disabled)
      }
    />
  )
  return (
    <div style={props.first ? styles.fieldFirst : styles.field}>
      <span style={styles.label}>{props.label}</span>
      {spec.kind === 'enum' ? (
        <span style={{ display: 'flex' }}>
          <EnumControl
            spec={spec}
            value={String(props.value)}
            disabled={disabled}
            t={props.t}
            onChange={props.onChange}
          />
        </span>
      ) : spec.kind === 'lines' ? (
        <textarea
          rows={4}
          spellCheck={false}
          aria-label={props.label}
          value={String(props.value)}
          disabled={disabled}
          onChange={(event: any) => props.onChange(event.target.value)}
          style={styles.input(invalid !== undefined, disabled)}
        />
      ) : secret ? (
        <span style={styles.secretField}>
          {control}
          <button
            type="button"
            style={styles.secretToggle}
            aria-label={props.t(revealed ? 'hideSecret' : 'showSecret')}
            title={props.t(revealed ? 'hideSecret' : 'showSecret')}
            aria-pressed={revealed}
            onClick={() => setRevealed(!revealed)}
          >
            {revealed ? <ui.IconEyeOffOutlineRegular /> : <ui.IconEyeOutlineRegular />}
          </button>
        </span>
      ) : (
        control
      )}
      <span style={styles.hint(invalid !== undefined)}>{invalid ?? props.hint}</span>
    </div>
  )
}
