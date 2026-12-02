import { React, ui } from './runtime'
import { modelRoute, optionKey, type FieldSpec } from '../config/field-schema'
import type { ModelCatalog, ModelRoute } from '../config/model-catalog'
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

/**
 * Menu trigger styled as the shell's own select: a filled 36px block with no
 * border. Hover is tracked here because the page has no stylesheet to hang a
 * `:hover` rule on.
 */
function MenuTrigger(props: {
  open: boolean
  disabled: boolean
  onClick: () => void
  children: any
}) {
  const [hover, setHover] = React.useState(false)
  const active = hover && !props.disabled
  return (
    <button
      type="button"
      disabled={props.disabled}
      aria-haspopup="menu"
      aria-expanded={props.open}
      onClick={props.onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...styles.menuTrigger,
        background: active
          ? 'var(--dsw-alias-interactive-bg-hover)'
          : 'var(--dsw-alias-bg-module-platform)',
        opacity: props.disabled ? 0.6 : 1,
        cursor: props.disabled ? 'default' : 'pointer'
      }}
    >
      <span style={styles.truncate}>{props.children}</span>
      <span
        style={{ display: 'inline-flex', transform: props.open ? 'rotate(180deg)' : 'none' }}
      >
        <ui.IconChevronDownOutlineRegular />
      </span>
    </button>
  )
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
        <MenuTrigger
          open={open}
          disabled={props.disabled}
          onClick={() => setOpen(!open)}
        >
          {props.t(optionKey(props.value))}
        </MenuTrigger>
      }
    />
  )
}

/** Menu ids are positional, so no provider or model id is ever spliced into the DOM. */
const INHERIT_ID = 'inherit'
const SAVED_ID = 'saved'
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
 * DSH already owns which providers and models exist, so the row is a menu over
 * the host's catalog and nothing here invents combinations. A saved route the
 * catalog no longer lists stays visible as one entry, so it is never silently
 * dropped, but it can only be replaced by something the host still offers.
 */
function ModelControl(props: {
  value: string
  disabled: boolean
  catalog: ModelCatalog | undefined
  pending: boolean
  t: Translate
  onChange: (next: string) => void
}) {
  const [open, setOpen] = React.useState(false)
  const routes = props.catalog?.routes ?? []
  const selected = routes.findIndex((route) => routeKey(route) === props.value)
  const saved = props.value !== '' && selected < 0
  const fallback = props.catalog?.fallback
  const inherit =
    fallback !== undefined && fallback.provider !== '' && fallback.model !== ''
      ? props.t('modelInheritFrom', { model: `${fallback.provider} / ${fallback.model}` })
      : props.t('modelInherit')
  const current =
    props.value === ''
      ? inherit
      : selected >= 0
        ? routeLabel(routes[selected])
        : props.t('modelSaved', { route: props.value })
  return (
    <ui.Menu
      open={open}
      onClose={() => setOpen(false)}
      items={[
        { id: INHERIT_ID, label: inherit },
        ...routes.map((route, index) => ({ id: `${ROUTE_PREFIX}${index}`, label: routeLabel(route) })),
        ...(saved ? [{ id: SAVED_ID, label: props.t('modelSaved', { route: props.value }) }] : [])
      ]}
      selectedId={
        props.value === '' ? INHERIT_ID : selected >= 0 ? `${ROUTE_PREFIX}${selected}` : SAVED_ID
      }
      onSelect={(id: string) => {
        setOpen(false)
        if (id === INHERIT_ID) props.onChange('')
        else if (id !== SAVED_ID) props.onChange(routeKey(routes[Number(id.slice(ROUTE_PREFIX.length))]))
      }}
      align="start"
      portal
      anchor={
        <MenuTrigger
          open={open}
          disabled={props.disabled || props.pending}
          onClick={() => setOpen(!open)}
        >
          {props.pending ? props.t('modelLoading') : current}
        </MenuTrigger>
      }
    />
  )
}

/** Render one configuration row: label and hint on the left, control where it fits. */
export function FieldRow(props: FieldRowProps) {
  const { spec, disabled, invalid } = props
  const [revealed, setRevealed] = React.useState(false)
  if (spec.kind === 'boolean') {
    return (
      <div style={props.first ? styles.fieldSwitchFirst : styles.fieldSwitch}>
        <span style={styles.rowText}>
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
  // Choice, number and model rows are short enough to sit beside their label;
  // free text and lists need the width, so they keep the stacked layout.
  const inline =
    spec.kind === 'enum' || spec.kind === 'model' || spec.kind === 'number' || spec.inline === true
  const width = spec.kind === 'number' ? 120 : 200
  const secret = spec.secret === true
  let control: any
  if (spec.kind === 'model') {
    control = (
      <ModelControl
        value={typeof props.value === 'string' ? props.value : ''}
        disabled={disabled}
        catalog={props.catalog}
        pending={props.catalogPending === true}
        t={props.t}
        onChange={props.onChange}
      />
    )
  } else if (spec.kind === 'enum') {
    control = (
      <EnumControl
        spec={spec}
        value={String(props.value)}
        disabled={disabled}
        t={props.t}
        onChange={props.onChange}
      />
    )
  } else if (spec.kind === 'lines' || spec.kind === 'paragraph') {
    control = (
      <textarea
        rows={spec.kind === 'paragraph' ? 5 : 4}
        spellCheck={false}
        aria-label={props.label}
        value={String(props.value)}
        disabled={disabled}
        onChange={(event: any) => props.onChange(event.target.value)}
        style={styles.input(invalid !== undefined, disabled)}
      />
    )
  } else {
    control = (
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
          inline
            ? styles.controlInput(width, invalid !== undefined, disabled)
            : {
                ...styles.input(invalid !== undefined, disabled),
                ...(secret ? { paddingRight: 36 } : {})
              }
        }
      />
    )
  }
  if (inline) {
    return (
      <div style={props.first ? styles.rowInlineFirst : styles.rowInline}>
        <span style={styles.rowText}>
          <span style={styles.label}>{props.label}</span>
          <span style={styles.hint(invalid !== undefined)}>
            {invalid ?? props.catalogError ?? props.hint}
          </span>
        </span>
        <span style={styles.rowControl}>{control}</span>
      </div>
    )
  }
  return (
    <div style={props.first ? styles.fieldFirst : styles.field}>
      <span style={styles.label}>{props.label}</span>
      {secret ? (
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
      <span style={styles.hint(invalid !== undefined)}>{invalid ?? props.catalogError ?? props.hint}</span>
    </div>
  )
}
