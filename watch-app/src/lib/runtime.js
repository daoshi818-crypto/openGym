// BlueOS pages have separate module bundles. The packer can also inline this
// module more than once inside one page bundle, so module-local state is not
// sufficient. Keep the owner on the shared JS global instead.
const sharedGlobal = typeof globalThis === 'object' && globalThis ? globalThis : null
const sharedState = sharedGlobal
  ? (sharedGlobal.__openGymRuntimeState ||= { owner: {} })
  : { owner: {} }

let owner = sharedState.owner
export function bindRuntime(app) {
  if (app && typeof app === 'object' && app !== owner) {
    const previous = owner?.openGymRuntime
    const target = app.openGymRuntime ||= {}
    if (previous && previous !== target) {
      for (const key of Object.keys(previous)) if (!(key in target)) target[key] = previous[key]
    }
    owner = app
    sharedState.owner = app
  }
}
export function runtime() { return owner.openGymRuntime ||= {} }
