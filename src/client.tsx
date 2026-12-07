import { bindRuntime, React, ui } from './ui/runtime'
import { createSettingsController } from './ui/controller'
import { en, zh } from './locale'
import { OneBotPanelPage } from './ui/page'

type ClientRequire = (id: string) => any

interface ClientModuleWindow extends Window {
  __ModuleLoader__: {
    load(module: {
      id: string
      factory: (require: ClientRequire) => { inject: string[]; apply(ctx: any): void }
    }): void
  }
}

const NS = 'onebot.settings'
/** Read-only status route the page polls; configuration writes go through configForms. */
const ENDPOINT = '/onebot/api'
/** Identity shared by the sidebar entry and the main panel it opens. */
const PANEL_ID = 'onebot'

/** The sidebar's OneBot row icon; the sidebar owns the button, label, and selected state. */
function OneBotPanelIcon({ size }: { size: number }) {
  return <ui.IconLinkOutlineRegular size={size} />
}

;(window as unknown as ClientModuleWindow).__ModuleLoader__.load({
  id: 'dsh-onebot',
  factory: (require: ClientRequire) => {
    bindRuntime({
      React: require('react'),
      ui: require('@deepseek-ai/dsh-client-ui-primitives')
    })
    function apply(ctx: any): void {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'onebot: settings locale')
      const t = ctx.locale.bind(NS)
      // The form is the Host's own `dsh-onebot` entry: schema validation, revision
      // fencing and read-only detection all stay on the Host side.
      const settings = createSettingsController(ctx.configForms, ENDPOINT)
      // Cross-plugin labels ride the shared locale service: resolve the entry
      // another plugin registered instead of importing or hardcoding its text.
      const translate = (namespace: string, key: string): string | undefined => {
        try {
          const text = ctx.locale.bind(namespace)(key)
          return typeof text === 'string' && text !== '' && text !== key ? text : undefined
        } catch {
          return undefined
        }
      }
      // The configuration page is a global panel: the sidebar row selects it
      // and the main column renders it, so it no longer hides inside Settings.
      ctx.effect(
        () =>
          ctx.slots.inject('main', () =>
            ctx.slots.register(
              {
                name: 'main',
                key: PANEL_ID,
                locale: NS,
                inject: () => ({ settings, translate })
              },
              OneBotPanelPage
            )
          ),
        'onebot: main panel'
      )
      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 20,
                locale: NS,
                label: () => t('nav')
              },
              OneBotPanelIcon
            )
          ),
        'onebot: sidebar panel'
      )
    }
    return { inject: ['slots', 'locale', 'configForms'], apply }
  }
})
