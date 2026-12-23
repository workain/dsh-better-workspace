// harness-control#2855: child sessions nested under their parent, in the whole
// shipped plugin. Fixtures stand in for the projection `workainSession/origin`
// that session-messenger will send. The forest itself: tests/nesting.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { HREF, mountTree } from './tree-dom.mjs'

let clock = 1000
const session = (id, parent, more = {}) => ({
  id, title: id, displayTitle: id, updatedAt: clock++,
  ...more,
  projectionValues: {
    'betterWorkspace/titleSource': 'user',
    ...(parent === undefined ? {} : { 'workainSession/origin': parent === null ? null : { parentSessionId: parent, depth: 1 } }),
  },
})
const byId = (...list) => Object.fromEntries(list.map((s) => [s.id, s]))
const work = (title, ids) => ({ workspaceId: title, title, path: '/fixture/' + title, sessionIds: ids })

/** Mounts, runs, always closes. `spaces`: workspace title -> session ids. */
const withTree = ({ sessions, spaces, workspaces, ...options }, run) => async () => {
  const tree = await mountTree({
    ...options,
    sessions: byId(...sessions),
    workspaces: { items: Object.entries(spaces || { W: sessions.map((s) => s.id) }).map(([title, ids]) => work(title, ids)), ...workspaces },
  })
  const doc = tree.window.document
  const keyOf = (el) => el.dataset.rowKey.slice('session:'.length)
  Object.assign(tree, {
    /** Session rows from top to bottom, one '.' per level below the first session level. */
    shown: () => {
      const rows = [...doc.querySelectorAll('.bw-session-row[data-row-key]')]
      const indent = (el) => parseInt(el.style.getPropertyValue('--bw-indent'), 10) / 12
      const base = Math.min(...rows.map(indent))
      return rows.map((el) => '.'.repeat(indent(el) - base) + keyOf(el))
    },
    toggle: (id) => tree.row(id).querySelector('.bw-kids'),
    open: (id) => tree.fire(tree.toggle(id), 'click'),
    dot: (id) => { const dot = tree.toggle(id).querySelector('[data-state]'); return dot && dot.dataset.state },
    mark: (id) => { const mark = tree.row(id).querySelector('.bw-started-by'); return mark && mark.getAttribute('aria-label') },
    badge: (id) => { const badge = tree.row(id).querySelector('.bw-elsewhere'); return badge && badge.textContent },
    set: (change) => tree.act(() => tree.lists.workspaces.set({ ...tree.lists.workspaces.getSnapshot(), ...change })),
    search: async (text) => {
      await tree.fire(doc.querySelector('[aria-label="search.placeholder"]'), 'click')
      const input = doc.querySelector('input.bw-input')
      await tree.act(() => {
        Object.getOwnPropertyDescriptor(tree.window.HTMLInputElement.prototype, 'value').set.call(input, text)
        input.dispatchEvent(new tree.window.Event('input', { bubbles: true }))
      })
    },
    drag: async (type, id, clientY = 0) => {
      const event = new tree.window.MouseEvent(type, { bubbles: true, cancelable: true, clientY })
      event.dataTransfer = { setData: () => {} }
      await tree.act(() => { tree.row(id).dispatchEvent(event) })
      return event.defaultPrevented
    },
  })
  try { await run(tree) } finally { await tree.close() }
}
const FAMILY = () => [session('p'), session('a', 'p'), session('b', 'p'), session('x')]

/* ------------------------- without the projection ------------------------- */

test('without the projection the tree is the one it always was', withTree({
  sessions: [session('g/one'), session('two'), session('three')], workspaces: { pinnedSessionIds: ['three'] },
}, async (tree) => {
  const html = () => tree.window.document.getElementById('root').innerHTML
  assert.deepEqual(tree.shown(), ['.g/one', 'three', 'two'])
  assert.doesNotMatch(html().replace(/<style>.*?<\/style>/s, ''), /bw-kids|bw-started-by|bw-elsewhere/)
  assert.equal(tree.row('two').hasAttribute('aria-expanded'), false)
  // An explicit null, what an ordinary session will carry, is the same thing.
  const before = html()
  const plain = tree.lists.sessions.getSnapshot()
  await tree.act(() => tree.lists.sessions.set({ ...plain, byId: Object.fromEntries(Object.entries(plain.byId).map(([id, s]) =>
    [id, { ...s, projectionValues: { ...s.projectionValues, 'workainSession/origin': null } }])) }))
  assert.equal(html(), before)
}))

/* ---------------------------- interaction table --------------------------- */

test('title groups: a nested child ignores its own group, the place of its parent wins', withTree({
  sessions: [session('g/p'), session('other/deep/a', 'g/p'), session('g/x')],
}, async (tree) => {
  const groups = () => [...tree.window.document.querySelectorAll('.bw-sgroup-row')].map((el) => el.querySelector('.bw-row-label').textContent + ' ' + el.querySelector('.bw-row-count').textContent)
  assert.deepEqual(groups(), ['g 3'], 'no group "other"; the child counts where it is shown')
  await tree.open('g/p')
  assert.deepEqual(tree.shown(), ['g/p', '.other/deep/a', 'g/x'])
  assert.equal(tree.title('other/deep/a').textContent, 'a')
}))

test('row limit: it counts top-level rows, children come with their parent', withTree({
  sessions: [session('p'), session('a', 'p'), session('b', 'p'), session('c', 'p'), session('x'), session('y'), session('z')],
}, async (tree) => {
  await tree.act(() => tree.actions.setPref('sessionLimit', 2))
  assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.equal(tree.window.document.querySelector('.bw-overflow-row').textContent, 'sessions.expand 2')
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', '.a', '.b', '.c', 'x'])
  // A child that needs somebody keeps its parent on screen, as its own row was kept before.
  await tree.act(() => tree.actions.setPref('sessionLimit', 1))
  const list = tree.lists.sessions.getSnapshot()
  await tree.act(() => tree.lists.sessions.set({ ...list, byId: { ...list.byId, k: session('k', 'z', { running: true }) }, ids: [...list.ids, 'k'] }))
  await tree.set({ items: [work('W', ['p', 'a', 'b', 'c', 'x', 'y', 'z', 'k'])] })
  assert.ok(tree.shown().includes('z'))
}))

test('collapse: closed by default, with a count and the strongest status dot', withTree({
  sessions: [...FAMILY(), session('c', 'a')],
  statuses: new Map([['b', { running: true }], ['c', { pendingInteraction: { kind: 'approval' } }]]),
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.equal(tree.toggle('p').textContent, '3')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'children.count 3')
  assert.equal(tree.toggle('p').getAttribute('aria-expanded'), 'false')
  assert.equal(tree.row('p').getAttribute('aria-expanded'), 'false')
  assert.equal(tree.dot('p'), 'warning')
  await tree.act(() => tree.lists.statuses.set(new Map([['b', { running: true }]])))
  assert.equal(tree.dot('p'), 'ongoing')
  await tree.act(() => tree.lists.statuses.set(new Map([['c', { completionUnread: true }]])))
  assert.equal(tree.dot('p'), 'done')
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'], 'every level opens on its own')
  assert.equal(tree.dot('p'), null, 'the open rows show their own')
  assert.equal(tree.dot('a'), 'done')
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.deepEqual(tree.took(), [], 'the toggle never opens a session')
}))

test('collapse: the choice is remembered per browser', async () => {
  let saved
  await withTree({ sessions: FAMILY() }, async (tree) => {
    await tree.open('p')
    saved = tree.view()
    assert.deepEqual(saved.sessionChildren, { p: true })
  })()
  await withTree({ sessions: FAMILY(), saved }, async (tree) => {
    assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'])
    await tree.open('p')
    assert.deepEqual(tree.view().sessionChildren, {}, 'closed is the default and is not stored')
  })()
  // A view saved by an older version has no such field.
  delete saved.sessionChildren
  await withTree({ sessions: FAMILY(), saved }, async (tree) => {
    assert.deepEqual(tree.shown(), ['p', 'x'])
    await tree.open('p')
    assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'])
  })()
})

test('search: a matching child shows its parent as context', withTree({
  sessions: [session('boss'), session('needle', 'boss'), session('hay', 'boss'), session('lone'), session('far', 'boss')],
  spaces: { W: ['boss', 'needle', 'hay', 'lone'], V: ['far'] },
}, async (tree) => {
  await tree.search('needle')
  assert.deepEqual(tree.shown(), ['boss', '.needle'])
  assert.equal(tree.toggle('boss'), null, 'search opens the branch, there is nothing to toggle')
  await tree.search('')
  await tree.search('far')
  assert.deepEqual(tree.shown().sort(), ['.far@boss', 'boss', 'far'], 'also under a parent in another workspace')
}))

test('drag: top-level rows only; a parent moves in the stored order alone', withTree({
  sessions: [...FAMILY(), session('g/y')],
}, async (tree) => {
  await tree.open('p')
  assert.equal(tree.row('p').getAttribute('draggable'), 'true')
  assert.equal(tree.row('a').getAttribute('draggable'), null)
  for (const id of ['x', 'g/y']) {
    await tree.drag('dragstart', id)
    assert.equal(await tree.drag('dragover', 'a'), false, 'a child is no drop target, also not for "leave the group"')
    await tree.drag('drop', 'a')
    await tree.drag('dragend', id)
  }
  assert.deepEqual(tree.took(), [])
  await tree.drag('dragstart', 'p')
  assert.equal(await tree.drag('dragover', 'x'), true)
  await tree.drag('drop', 'x')
  assert.deepEqual(tree.took(), ['move:W,p,g/y'], 'one move, of the parent')
  await tree.set({ items: [work('W', ['a', 'b', 'x', 'p', 'g/y'])] })
  assert.deepEqual(tree.shown(), ['.g/y', 'x', 'p', '.a', '.b'], 'the children follow on screen')
}))

test('batch select: a parent does not select its children, each row is picked alone', withTree({
  sessions: [...FAMILY(), session('far', 'p')], spaces: { W: ['p', 'a', 'b', 'x'], V: ['far'] },
}, async (tree) => {
  const selected = () => [...tree.window.document.querySelectorAll('[aria-selected="true"]')].map((el) => el.dataset.rowKey.slice(8))
  await tree.open('p')
  await tree.pickMenu('p', 'select')
  assert.deepEqual(selected(), ['p'])
  await tree.fire(tree.row('a'), 'click')
  assert.deepEqual(selected(), ['p', 'a'])
  await tree.fire(tree.row('far@p'), 'click')
  assert.deepEqual(selected(), ['p', 'a'], 'a second row belongs to the selection of its own workspace')
  assert.deepEqual(tree.took(), ['open:far'])
}))

test('archived-only view: no nesting', withTree({
  sessions: FAMILY(), workspaces: { archivedSessionIds: ['p', 'a'] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['b', 'x'])
  await tree.act(() => tree.actions.setArchivedFilter('only'))
  assert.deepEqual(tree.shown(), ['p', 'a'])
  assert.equal(tree.toggle('p'), null)
  assert.equal(tree.mark('a'), null)
}))

test('flat view: no nesting', withTree({ sessions: FAMILY() }, async (tree) => {
  await tree.act(() => tree.actions.setGroupBy('flat'))
  assert.deepEqual(tree.shown(), ['p', 'a', 'b', 'x'])
  assert.equal(tree.toggle('p'), null)
}))

/* --------------------------------- pinned --------------------------------- */

test('pinned: a parent keeps its children under it in the pinned block, shown once', withTree({
  sessions: FAMILY(), spaces: { W: ['x', 'a', 'p', 'b'] }, workspaces: { pinnedSessionIds: ['p'] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['p', 'x'], 'collapsed by default, as everywhere')
  assert.equal(tree.toggle('p').textContent, '2')
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'])
  await tree.set({ pinnedSessionIds: [] })
  assert.deepEqual(tree.shown(), ['x', 'p', '.a', '.b'], 'unpinned, it goes back to its place')
}))

test('pinned: a child is a row of its own with the mark, outside number and dot', withTree({
  sessions: [...FAMILY(), session('c', 'a')], workspaces: { pinnedSessionIds: ['a'] },
  statuses: new Map([['a', { pendingInteraction: { kind: 'approval' } }], ['b', { completionUnread: true }]]),
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['a', 'p', 'x'])
  assert.equal(tree.mark('a'), 'children.startedBy p')
  assert.equal(tree.toggle('p').textContent, '1')
  assert.equal(tree.dot('p'), 'done')
  await tree.open('a')
  assert.deepEqual(tree.shown(), ['a', '.c', 'p', 'x'], 'its own children stay under it')
  await tree.set({ pinnedSessionIds: ['a', 'p'] })
  assert.deepEqual(tree.shown(), ['p', 'a', '.c', 'x'], 'both pinned: each has its own row')
  assert.equal(tree.mark('a'), 'children.startedBy p')
  await tree.set({ pinnedSessionIds: [] })
  assert.deepEqual(tree.shown(), ['p', 'x'], 'unpinned, the child is back under its parent')
  assert.equal(tree.toggle('p').textContent, '3')
  assert.equal(tree.dot('p'), 'warning')
}))

test('pinned: a child in another workspace changes nothing about its second row', withTree({
  sessions: [session('p'), session('x'), session('y'), session('far', 'p')],
  spaces: { W: ['p', 'x'], V: ['y', 'far'] }, workspaces: { pinnedSessionIds: ['far'] },
}, async (tree) => {
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', '.far@p', 'x', 'far', 'y'])
  assert.equal(tree.toggle('p').textContent, '1')
  assert.equal(tree.badge('far@p'), 'V')
}))

/* ---------------------- other places, links, orphans ---------------------- */

test('another workspace: the child stays at home, a second row with a badge opens the same session', withTree({
  sessions: [session('p'), session('far', 'p'), session('loose', 'p')], spaces: { W: ['p'], V: ['far'] },
}, async (tree) => {
  await tree.open('p')
  // Rows in a workspace sit one level deeper than the Ungrouped ones.
  assert.deepEqual(tree.shown(), ['.p', '..far@p', '..loose@p', '.far', 'loose'])
  assert.equal(tree.badge('far@p'), 'V')
  assert.equal(tree.badge('loose@p'), 'group.ungrouped')
  assert.equal(tree.badge('far'), null)
  await tree.fire(tree.row('far@p'), 'click')
  await tree.fire(tree.row('far'), 'click')
  assert.deepEqual(tree.took(), ['open:far', 'open:far'])
}))

test('a parent that is archived or missing: a top-level row with the mark', withTree({
  sessions: [session('p'), session('a', 'p'), session('m', 'gone'), session('self', 'self'), session('r1', 'r2'), session('r2', 'r1')],
}, async (tree) => {
  assert.equal(tree.mark('m'), 'children.startedByOther')
  assert.equal(tree.mark('self'), null)
  assert.deepEqual(tree.shown(), ['p', 'm', 'self', 'r1', 'r2'])
  await tree.set({ archivedSessionIds: ['p'] })
  assert.deepEqual(tree.shown(), ['a', 'm', 'self', 'r1', 'r2'])
  assert.equal(tree.mark('a'), 'children.startedBy p')
}))

test('children nest in the Ungrouped block too', withTree({ sessions: FAMILY(), spaces: { W: [] } }, async (tree) => {
  assert.deepEqual(tree.shown().sort(), ['p', 'x'])
  await tree.open('p')
  assert.deepEqual(tree.shown().filter((id) => id.startsWith('.')).sort(), ['.a', '.b'])
}))

test('nested and second rows are the same real links as every row', withTree({
  sessions: [...FAMILY(), session('far', 'p')], spaces: { W: ['p', 'a', 'b', 'x'], V: ['far'] },
}, async (tree) => {
  await tree.open('p')
  for (const [key, id] of [['a', 'a'], ['far@p', 'far']]) {
    assert.equal(tree.title(key).getAttribute('href'), HREF(id), 'copying the link copies this address')
    assert.equal(await tree.fire(tree.title(key), 'click'), true)
    assert.deepEqual(tree.took(), ['open:' + id])
    assert.equal(await tree.fire(tree.title(key), 'click', { ctrlKey: true }), false, 'the browser opens the tab')
    assert.equal(await tree.fire(tree.title(key), 'auxclick', { button: 1 }), false)
    assert.deepEqual(tree.took(), [])
    await tree.fire(tree.row(key), 'click', { ctrlKey: true })
    await tree.fire(tree.row(key), 'auxclick', { button: 1 })
    assert.deepEqual(tree.took(), ['window:' + id, 'window:' + id])
  }
  await tree.fire(tree.toggle('p'), 'click', { ctrlKey: true })
  await tree.fire(tree.row('p').querySelector('.bw-kids'), 'auxclick', { button: 1 })
  await tree.fire(tree.toggle('p'), 'dblclick')
  assert.deepEqual(tree.took(), [], 'the toggle opens no window')
  assert.equal(tree.window.document.querySelector('[data-modal]'), null, 'and does not rename')
}))
