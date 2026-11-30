import { React, ui } from './runtime'
import { modelRoute, optionKey, type FieldSpec } from '../field-schema'
import type { ModelCatalog, ModelRoute } from '../model-catalog'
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
  /** Provider/model routes the host offers, once they are known. */
  readonly catalog?: ModelCatalog
  /** The catalog request has not settled yet. */
  readonly catalogPending?: boolean
  /** Why the catalog could not be read, when it failed. */
  readonly catalogError?: string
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

/** Menu ids are positional, so no provider or model id is ever spliced into the DOM. */
const INHERIT_ID = 'inherit'
const CUSTOM_ID = 'custom'
const ROUTE_PREFIX = 'route:'

/** The single value one provider/model pair round-trips through. */
function routeKey(route: ModelRoute): string {
  return modelRoute(route.provider, route.model)
}

/** Readable label for one route: provider name, then the model name. */
function routeLabel(route: ModelRoute): string {
  const model =
    route.modelName === route.model ? route.model : `${route.modelName} (${route.model})`
  return route.providerName === route.provider ? model : `${route.providerName} · ${model}`
}

/**
 * Provider and model picked as one route.
 *
 * The host's catalog is the only place a valid pair comes from, so the row is a
 * menu rather than two text boxes. A route the catalog cannot name — a saved
 * value whose provider is temporarily absent, or a model the adapter does not
 * advertise — keeps working through the manual fields behind "自定义".
 */
function ModelControl(props: {
  value: string
  invalid: boolean
  disabled: boolean
  catalog: ModelCatalog | undefined
  pending: boolean
  t: Translate
  onChange: (next: string) => void
}) {
  const [open, setOpen] = React.useState(false)
  const [custom, setCustom] = React.useState(false)
  const routes = props.catalog?.routes ?? []
  const selected = routes.findIndex((route) => routeKey(route) === props.value)
  // Until the catalog arrives nothing can look "unlisted", so a saved route
  // must not flash into the manual fields on the way in.
  const manual = !props.pending && (custom || (props.value !== '' && selected < 0))
  if (manual) {
    const at = props.value.indexOf('/')
    const provider = at < 0 ? props.value : props.value.slice(0, at)
    const model = at < 0 ? '' : props.value.slice(at + 1)
    return (
      <span style={styles.modelManual}>
        <input
          type="text"
          spellCheck={false}
          aria-label={props.t('modelProvider')}
          placeholder={props.t('modelProvider')}
          value={provider}
          disabled={props.disabled}
          aria-invalid={props.invalid}
          onChange={(event: any) => props.onChange(`${event.target.value}/${model}`)}
          style={styles.modelInput(props.invalid, props.disabled)}
        />
        <input
          type="text"
          spellCheck={false}
          aria-label={props.t('model')}
          placeholder={props.t('model')}
          value={model}
          disabled={props.disabled}
          aria-invalid={props.invalid}
          onChange={(event: any) => props.onChange(`${provider}/${event.target.value}`)}
          style={styles.modelInput(props.invalid, props.disabled)}
        />
        <ui.Button
          variant="toolbar"
          disabled={props.disabled}
          onClick={() => {
            setCustom(false)
            if (selected < 0) props.onChange('')
          }}
        >
          {props.t('modelBackToList')}
        </ui.Button>
      </span>
    )
  }
  const fallback = props.catalog?.fallback
  const inherit =
    fallback !== undefined && fallback.provider !== '' && fallback.model !== ''
      ? props.t('modelInheritFrom', { model: `${fallback.provider} / ${fallback.model}` })
      : props.t('modelInherit')
  const current =
    props.value === '' ? inherit : selected >= 0 ? routeLabel(routes[selected]) : props.value
  return (
    <ui.Menu
      open={open}
      onClose={() => setOpen(false)}
      items={[
        { id: INHERIT_ID, label: inherit },
        ...routes.map((route, index) => ({ id: `${ROUTE_PREFIX}${index}`, label: routeLabel(route) })),
        { id: CUSTOM_ID, label: props.t('modelCustom') }
      ]}
      selectedId={
        props.value === '' ? INHERIT_ID : selected >= 0 ? `${ROUTE_PREFIX}${selected}` : CUSTOM_ID
      }
      onSelect={(id: string) => {
        setOpen(false)
        if (id === INHERIT_ID) props.onChange('')
        else if (id === CUSTOM_ID) setCustom(true)
        else props.onChange(routeKey(routes[Number(id.slice(ROUTE_PREFIX.length))]))
      }}
      align="start"
      portal
      anchor={
        <ui.Button
          variant="toolbar"
          disabled={props.disabled || props.pending}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span style={styles.truncate}>{props.pending ? props.t('modelLoading') : current}</span>
          <span
            style={{ display: 'inline-flex', marginLeft: 6, transform: open ? 'rotate(180deg)' : 'none' }}
          >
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
  if (spec.kind === 'model') {
    return (
      <div style={props.first ? styles.fieldFirst : styles.field}>
        <span style={styles.label}>{props.label}</span>
        <ModelControl
          value={typeof props.value === 'string' ? props.value : ''}
          invalid={invalid !== undefined}
          disabled={disabled}
          catalog={props.catalog}
          pending={props.catalogPending === true}
          t={props.t}
          onChange={props.onChange}
        />
        <span style={styles.hint(invalid !== undefined)}>
          {invalid ?? props.catalogError ?? props.hint}
        </span>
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
