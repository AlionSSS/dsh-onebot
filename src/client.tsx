import { bindRuntime } from './ui/runtime'
import { createSettingsController } from './ui/controller'
import { en, zh } from './ui/i18n'
import { OneBotSettingsPage } from './ui/page'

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
      // The form is the Host's own `onebot` entry: schema validation, revision
      // fencing and read-only detection all stay on the Host side.
      const settings = createSettingsController(ctx.configForms, ENDPOINT)
      ctx.effect(
        () =>
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: 'onebot',
                order: 20,
                label: () => t('nav'),
                locale: NS,
                inject: () => ({ settings })
              },
              OneBotSettingsPage
            )
          ),
        'onebot: settings section'
      )
    }
    return { inject: ['slots', 'locale', 'configForms'], apply }
  }
})
