// harness-control#2854: session rows are real links while the optional
// `sessionLinks` service (workain/dsh-workain-plugins#26) is present.
//
// The shipped plugin runs whole: the real apply() registers the real sidebar
// seat over fake Host services, and jsdom dispatches the events. The service
// itself is a fake built to its settled interface.
import test from 'node:test'
import assert from 'node:assert/strict'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { chunk, source } from './chunks.mjs'

// react-dom looks for a DOM once, while it loads.
globalThis.window = new JSDOM('').window
globalThis.document = window.document
globalThis.navigator ??= window.navigator
const { createRoot } = await import('react-dom/client')

const HREF = (id) => 'https://dsh.invalid/?session=' + id

const observable = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const selectorHook = (value) => (selector) => selector(value)

/** Minimal stand-in for dsh-client-store: actions mutate a draft copy. */
const storeKit = {
  defineStore: (definition) => ({
    create: () => {
      let state = definition.init()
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
      return { actions, getSnapshot: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) } }
    },
  }),
}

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

const SESSIONS = {
  plain: { id: 'plain', title: 'Plain', displayTitle: 'Plain', updatedAt: 3 },
  other: { id: 'other', title: 'Other', displayTitle: 'Other', updatedAt: 2 },
  old: { id: 'old', title: 'Old', displayTitle: 'Old', updatedAt: 1 },
  // A blank session is listed only while it is the open one.
  fresh: { id: 'fresh', title: 'Fresh', displayTitle: 'Fresh', updatedAt: 4, blank: true, retainedBy: { mainView: 1 } },
}

async function mountTree({ present = true } = {}) {
  const dom = new JSDOM('<!DOCTYPE html><div id="root"></div>', { url: 'https://dsh.invalid/' })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  const calls = []
  const links = {
    hrefFor: (id) => HREF(id),
    openInNewWindow: (id) => { calls.push('window:' + id) },
  }

  const lists = {
    sessions: { ids: Object.keys(SESSIONS), byId: SESSIONS, phase: 'ready', projectionsBySession: {} },
    workspaces: {
      items: [{ workspaceId: 'w1', title: 'Work', path: '/fixture/work', sessionIds: Object.keys(SESSIONS) }],
      phase: 'ready', state: 'idle', archivedSessionIds: ['old'], pinnedSessionIds: [],
    },
  }
  const seats = new Map()
  const host = createContext({
    slots: {
      getVersion: () => 0, subscribe: () => () => {}, entries: () => [],
      inject: (name, register) => { register() },
      register: (options, component) => { seats.set(options.name, { options, component }); return () => {} },
    },
    sessions: { list: observable(lists.sessions), refresh: async () => {} },
    workspaces: { list: observable(lists.workspaces) },
    uiWorkspace: { openSession: (id) => { calls.push('open:' + id) } },
    locale: { register: () => () => {}, bind: () => (key) => (key === 'row.archived' ? 'Archived row' : key) },
    remote: { $mount: async () => () => {} },
    'remote.betterWorkspaceTitles': { read: async () => ({ ok: true, value: [] }) },
    ...(present ? { sessionLinks: links } : {}),
  })

  let menu = null
  const ui = {
    Menu: (props) => { if (props.open) menu = props; return props.anchor || null },
    Modal: (props) => (props.open ? React.createElement('section', { 'data-modal': props.title }, props.children) : null),
    Button: (props) => React.createElement('button', { type: 'button' }, props.children),
  }
  const modules = { react: React, '@deepseek-ai/dsh-client-store': storeKit, '@deepseek-ai/dsh-client-ui-primitives': ui }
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
    ...seat.options.inject(), wide: true, t: (key) => key,
    useSessions: selectorHook(lists.sessions), useWorkspaces: selectorHook(lists.workspaces),
    useSessionStatus: selectorHook(new Map()), useDirectoryFlow: selectorHook(false),
  }
  const { actions } = props.localStore()
  actions.setSessionsExpanded('w1', true)
  actions.setArchivedFilter('show')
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
    window, host, links, calls, row, title, fire,
    took: () => calls.splice(0),
    pickMenu: async (id, item) => {
      await fire(row(id), 'contextmenu')
      assert.ok(menu, 'the row menu opened')
      await act(async () => { menu.onSelect(item) })
    },
    close: async () => { await act(async () => root.unmount()); window.close(); console.warn = quiet },
  }
}

const withTree = (options, run) => async () => {
  const tree = await mountTree(options)
  try { await run(tree) } finally { await tree.close() }
}

test('the title is a real link and a plain click still opens in place', withTree({}, async (tree) => {
  const { fire, title, row, took } = tree
  assert.equal(title('plain').tagName, 'A')
  assert.equal(title('plain').getAttribute('href'), HREF('plain'))
  assert.equal(title('plain').textContent, 'Plain')
  assert.equal(await fire(title('plain'), 'click'), true, 'the navigation is cancelled')
  assert.deepEqual(took(), ['open:plain'])
  await fire(row('plain'), 'click')
  assert.deepEqual(took(), ['open:plain'])
}))

test('modified and middle clicks on the title belong to the browser alone', withTree({}, async (tree) => {
  const { fire, title, took } = tree
  for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    assert.equal(await fire(title('plain'), 'click', init), false, 'the browser keeps ' + JSON.stringify(init))
  }
  assert.equal(await fire(title('plain'), 'mousedown', { button: 1 }), false)
  assert.equal(await fire(title('plain'), 'auxclick', { button: 1 }), false)
  assert.deepEqual(took(), [], 'no second window and no open in place')
}))

test('ctrl, cmd and middle click on the rest of the row open exactly one window', withTree({}, async (tree) => {
  const { fire, row, took } = tree
  const time = row('plain').querySelector('.bw-row-time')
  for (const target of [row('plain'), time]) {
    await fire(target, 'click', { ctrlKey: true })
    assert.deepEqual(took(), ['window:plain'])
    await fire(target, 'click', { metaKey: true })
    assert.deepEqual(took(), ['window:plain'])
    assert.equal(await fire(target, 'mousedown', { button: 1 }), true, 'no autoscroll')
    await fire(target, 'auxclick', { button: 1 })
    assert.deepEqual(took(), ['window:plain'])
  }
  await fire(row('plain'), 'auxclick', { button: 2 })
  assert.deepEqual(took(), [], 'the right button is not a middle click')
}))

test('the row does not answer for a control inside it', withTree({}, async (tree) => {
  const { fire, row, took, window } = tree
  const control = row('plain').appendChild(window.document.createElement('button'))
  await fire(control, 'auxclick', { button: 1 })
  await fire(control, 'click', { ctrlKey: true })
  assert.deepEqual(took(), [])
}))

test('while a batch selection is open every click selects', withTree({}, async (tree) => {
  const { fire, row, title, took } = tree
  await tree.pickMenu('plain', 'select')
  assert.equal(row('plain').getAttribute('aria-selected'), 'true')
  assert.equal(title('other').tagName, 'SPAN')
  await fire(title('other'), 'click', { ctrlKey: true })
  assert.equal(row('other').getAttribute('aria-selected'), 'true')
  await fire(row('other'), 'click')
  assert.equal(row('other').getAttribute('aria-selected'), null)
  await fire(row('other'), 'auxclick', { button: 1 })
  assert.deepEqual(took(), [])
}))

test('double click on the title link still renames', withTree({}, async (tree) => {
  await tree.fire(tree.title('plain'), 'dblclick')
  assert.ok(tree.window.document.querySelector('[data-modal]'), 'the rename dialog opened')
}))

test('the row stays the drag source, the link is not draggable', withTree({}, async (tree) => {
  const { row, title, window } = tree
  assert.equal(title('plain').getAttribute('draggable'), 'false')
  assert.equal(row('plain').getAttribute('draggable'), 'true')
  const data = []
  const event = new window.Event('dragstart', { bubbles: true, cancelable: true })
  event.dataTransfer = { setData: (type, value) => data.push([type, value]) }
  await act(async () => { row('plain').dispatchEvent(event) })
  assert.deepEqual(data, [['text/plain', 'plain']])
}))

test('archived and blank rows carry no link and react as before', withTree({}, async (tree) => {
  const { fire, row, title, took, window } = tree
  assert.equal(title('old').tagName, 'SPAN')
  await fire(row('old'), 'auxclick', { button: 1 })
  assert.deepEqual(took(), [])
  await fire(row('old'), 'click', { ctrlKey: true })
  assert.deepEqual(took(), [])
  assert.match(window.document.querySelector('[data-modal]').textContent, /Archived row/)
  assert.equal(title('fresh').tagName, 'SPAN')
  await fire(row('fresh'), 'click', { ctrlKey: true })
  assert.deepEqual(took(), ['open:fresh'])
}))

test('without the service a row is the plain row it always was', withTree({ present: false }, async (tree) => {
  const { fire, row, title, took } = tree
  assert.equal(title('plain').outerHTML, '<span class="bw-row-label bw-title">Plain</span>')
  assert.equal(row('plain').querySelector('a'), null)
  await fire(row('plain'), 'click', { ctrlKey: true })
  assert.deepEqual(took(), ['open:plain'])
  await fire(row('plain'), 'auxclick', { button: 1 })
  assert.deepEqual(took(), [])
}))

test('the service may arrive late, go away and come back', withTree({ present: false }, async (tree) => {
  const { host, links, title, fire, row, took } = tree
  const before = row('plain').outerHTML
  await act(async () => { host.mount('sessionLinks', links) })
  assert.equal(title('plain').getAttribute('href'), HREF('plain'))
  await act(async () => { host.unmount('sessionLinks') })
  assert.equal(row('plain').outerHTML, before, 'the row is back to its form without the service')
  await fire(row('plain'), 'click', { metaKey: true })
  assert.deepEqual(took(), ['open:plain'])
  await act(async () => { host.mount('sessionLinks', { ...links, hrefFor: (id) => HREF(id) + '&v=2' }) })
  assert.equal(title('plain').getAttribute('href'), HREF('plain') + '&v=2')
}))

test('a service present at start is also released when it goes away', withTree({}, async (tree) => {
  assert.equal(tree.title('plain').tagName, 'A')
  await act(async () => { tree.host.unmount('sessionLinks') })
  assert.equal(tree.title('plain').tagName, 'SPAN')
}))
