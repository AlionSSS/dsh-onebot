/**
 * Handles the module-loader factory receives, shared by every browser module.
 *
 * The client bundle is not built against `react` or the design system as npm
 * dependencies: both arrive as `require(...)` arguments at load time. Binding
 * them once here keeps the JSX transform's `React` identifier resolvable in
 * every module without importing a package the bundle cannot resolve.
 */

/** React namespace bound by {@link bindRuntime}. */
export let React: any

/** `@deepseek-ai/dsh-client-ui-primitives` bound by {@link bindRuntime}. */
export let ui: any

/** Bind the load-time handles; must run before any component renders. */
export function bindRuntime(values: { React: any; ui: any }): void {
  React = values.React
  ui = values.ui
}
