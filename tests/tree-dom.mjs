// The shipped plugin, whole, in jsdom: the real apply() registers the real
// sidebar seat over fake Host services, and jsdom dispatches the events.
import assert from 'node:assert/strict'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { chunk, source } from './chunks.mjs'

// react-dom looks for a DOM once, while it loads.
globalThis.window = new JSDOM('').window
globalThis.document = window.document
globalThis.navigator ??= window.navigator
const { createRoot } = await import('react-dom/client')

export const HREF = (id) => 'https://dsh.invalid/?session=' + id

/** A Host stream: `set` publishes a new snapshot, as the real stores do. */
const stream = (value) => {
  const listeners = new Set()
  const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener) }
  return {
    getSnapshot: () => value,
    subscribe,
    set: (next) => { value = next; for (const listener of [...listeners]) listener() },
    hook: (selector) => selector(React.useSyncExternalStore(subscribe, () => value)),
  }
}

/** Minimal stand-in for dsh-client-store: actions mutate a draft copy. */
const storeKitOf = (saved, created = () => {}) => ({
  defineStore: (definition) => ({
    create: () => {
      // As in dsh, a persisted snapshot REPLACES the initial state.
      let state = saved && definition.persist === 'dsh.betterWorkspace.view.v1' ? structuredClone(saved) : definition.init()
      const listeners = new Set()
      const actions = {}
      for (const [name, action] of Object.entries(definition.actions)) {
        actions[name] = (...args) => {
          const draft = structuredClone(state)
          action(draft, ...args)
          state = draft
          for (const listener of [...listeners]) listener()
        }
      }
      const store = { actions, getSnapshot: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) } }
      if (definition.persist === 'dsh.betterWorkspace.view.v1') created(store)
      return store
    },
  }),
})

/** The two context verbs the plugin uses, with cordis' soft-inject lifecycle. */
function createContext(services) {
  const fibers = []
  const start = (fiber) => {
    if (fiber.disposers || !fiber.names.every((name) => services[name] !== undefined)) return
    fiber.disposers = []
    fiber.run({ ...services, effect: (setup) => { fiber.disposers.push(setup()) } })
  }
  const stop = (fiber) => {
    const disposers = fiber.disposers || []
    fiber.disposers = null
    for (const dispose of disposers.reverse()) dispose()
  }
  return {
    ctx: {
      ...services,
      get: (name) => services[name],
      effect: (setup) => { setup() },
      inject: (names, run) => { const fiber = { names, run, disposers: null }; fibers.push(fiber); start(fiber) },
    },
    mount: (name, value) => { services[name] = value; fibers.forEach(start) },
    unmount: (name) => { delete services[name]; fibers.filter((fiber) => fiber.names.includes(name)).forEach(stop) },
  }
}

/**
 * @param sessions - id -> summary, @param workspaces - fields of the workspace
 * list, @param statuses - Map id -> live status, @param saved - a persisted view,
 * @param services - (lists, calls) => more or other Host services.
 */
export async function mountTree({ present = true, sessions, workspaces, statuses = new Map(), saved, services } = {}) {
  const dom = new JSDOM('<!DOCTYPE html><div id="root"></div>', { url: 'https://dsh.invalid/' })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true })
  const calls = []
  const links = {
    hrefFor: (id) => HREF(id),
    openInNewWindow: (id) => { calls.push('window:' + id) },
  }

  const lists = {
    sessions: stream({ ids: Object.keys(sessions), byId: sessions, phase: 'ready', projectionsBySession: {} }),
    workspaces: stream({ phase: 'ready', state: 'idle', archivedSessionIds: [], pinnedSessionIds: [], ...workspaces }),
    statuses: stream(statuses),
  }
  const seats = new Map()
  const host = createContext({
    slots: {
      getVersion: () => 0, subscribe: () => () => {}, entries: () => [],
      inject: (name, register) => { register() },
      register: (options, component) => { seats.set(options.name, { options, component }); return () => {} },
    },
    sessions: { list: lists.sessions, refresh: async () => {} },
    workspaces: {
      list: lists.workspaces,
      insertSessionBefore: async (...args) => { calls.push('move:' + args.join(',')) },
    },
    uiWorkspace: { openSession: (id) => { calls.push('open:' + id) } },
    locale: { register: () => () => {}, bind: () => (key) => (key === 'row.archived' ? 'Archived row' : key) },
    remote: { $mount: async () => () => {} },
    'remote.betterWorkspaceTitles': { read: async () => ({ ok: true, value: [] }) },
    ...(present ? { sessionLinks: links } : {}),
    ...(services ? services(lists, calls) : {}),
  })

  let menu = null
  let view = null
  const ui = {
    Menu: (props) => { if (props.open) menu = props; return props.anchor || null },
    Modal: (props) => (props.open ? React.createElement('section', { 'data-modal': props.title }, props.children, props.footer) : null),
    StateDot: (props) => React.createElement('i', { 'data-state': props.state }),
    Button: (props) => React.createElement('button', { type: 'button', onClick: props.onClick, disabled: props.disabled, 'data-variant': props.variant }, props.children),
  }
  const modules = { react: React, '@deepseek-ai/dsh-client-store': storeKitOf(saved, (store) => { view = store }), '@deepseek-ai/dsh-client-ui-primitives': ui }
  const require = (id) => modules[id] || {}
  require.async = async (path) => chunk(path.slice('./client.'.length, -'.js'.length), modules)
  let plugin
  window.__ModuleLoader__ = { load: ({ factory }) => { plugin = factory(require) } }
  window.fetch = globalThis.fetch = async () => { throw new Error('no network in this test') }
  const quiet = console.warn
  console.warn = () => {}
  new Function('window', 'document', 'localStorage', source('src/client.js'))(window, window.document, window.localStorage)
  await plugin.apply(host.ctx)

  const seat = seats.get('sidebar.workspaces')
  assert.ok(seat, 'the plugin registered its sidebar seat')
  const props = {
    ...seat.options.inject(), wide: true, t: (key, params) => (params ? key + ' ' + Object.values(params).join(' ') : key),
    useSessions: lists.sessions.hook, useWorkspaces: lists.workspaces.hook,
    useSessionStatus: lists.statuses.hook, useDirectoryFlow: (selector) => selector(false),
  }
  const { actions } = props.localStore()
  const root = createRoot(window.document.getElementById('root'))
  await act(async () => root.render(React.createElement(seat.component, props)))

  const row = (id) => window.document.querySelector(`[data-row-key="session:${id}"]`)
  const title = (id) => row(id).querySelector('.bw-title')
  // Dispatches and reports whether the page cancelled the browser's default.
  const fire = async (target, type, init = {}) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })
    // jsdom cannot navigate; observe the verdict first, then stop its attempt.
    let cancelled
    window.addEventListener(type, (e) => { cancelled = e.defaultPrevented; e.preventDefault() }, { once: true })
    // A handler that stopped propagation never reaches window: read it after.
    await act(async () => { target.dispatchEvent(event) })
    return cancelled === undefined ? event.defaultPrevented : cancelled
  }
  return {
    window, host, links, calls, row, title, fire, lists, actions,
    /** What this browser would have persisted. */
    view: () => view.getSnapshot(),
    act: (run) => act(async () => { await run() }),
    took: () => calls.splice(0),
    menuOf: async (id) => { await fire(row(id), 'contextmenu'); return menu.items.map((item) => item.id) },
    /** Selects an entry of the menu that is open now. */
    selectMenu: (item) => act(async () => { menu.onSelect(item) }),
    pickMenu: async (id, item) => {
      await fire(row(id), 'contextmenu')
      assert.ok(menu, 'the row menu opened')
      await act(async () => { menu.onSelect(item) })
    },
    close: async () => { await act(async () => root.unmount()); window.close(); console.warn = quiet },
  }
}
