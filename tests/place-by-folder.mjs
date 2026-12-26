// harness-control#2749: a session is drawn under its folder, whatever the
// workspace list says or does not say yet. The whole shipped plugin in jsdom.
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { mountTree } from './tree-dom.mjs'

let clock = 1000
const session = (id, cwd, more = {}) => ({ id, title: id, displayTitle: id, updatedAt: clock--, ...(cwd === undefined ? {} : { cwd }), ...more })
const work = (title, path, sessionIds) => ({ workspaceId: title, title, path, sessionIds })
const withTree = ({ sessions, ...options }, run) => async () => {
  const tree = await mountTree({ ...options, sessions: Object.fromEntries(sessions.map((s) => [s.id, s])) })
  const doc = tree.window.document
  Object.assign(tree, {
    /** Every row from top to bottom: folders and blocks by their label and number, sessions by id. */
    shown: () => [...doc.querySelectorAll('[data-row-key]')].flatMap((el) => {
      const key = el.dataset.rowKey
      if (key.startsWith('session:')) return ['- ' + key.slice('session:'.length)]
      if (key.startsWith('ws-')) return [key.slice(3)]
      if (key === 'ungrouped-label' || key.startsWith('folder:')) return [el.querySelector('.bw-row-label').textContent + ' ' + el.querySelector('.bw-row-count').textContent]
      return ['(' + el.textContent + ')']
    }),
    /** The workspace a session's row stands in: the nearest workspace row above it with a smaller indent. */
    ownerOf: (id) => {
      const rows = [...doc.querySelectorAll('[data-row-key]')]
      const indent = (el) => parseInt(el.style.getPropertyValue('--bw-indent'), 10)
      const at = rows.indexOf(tree.row(id))
      const owner = rows.slice(0, at).reverse().find((el) => el.dataset.rowKey.startsWith('ws-') && indent(el) < indent(rows[at]))
      return owner && owner.dataset.rowKey.slice(3)
    },
    block: (key) => doc.querySelector(`[data-row-key="${key}"]`),
    set: (change) => tree.act(() => tree.lists.workspaces.set({ ...tree.lists.workspaces.getSnapshot(), ...change })),
  })
  try { await run(tree) } finally { await tree.close() }
}
const PENDING = { items: [], phase: 'pending', state: 'loading' }
const ALL = [work('one', '/r/one', ['a']), work('two', '/r/two', ['b'])]

test('a partial list: each session stands under its own folder and none under Ungrouped; the full list corrects it', withTree({
  sessions: [session('a', '/r/one'), session('b', '/r/two'), session('c', '/r/two')], workspaces: { items: [ALL[0]] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['one', '- a', 'two 2', '- b', '- c'])
  assert.equal(tree.block('folder:/r/two').title, '/r/two')
  await tree.set({ items: [ALL[0], work('two', '/r/two', ['b', 'c'])] })
  assert.deepEqual(tree.shown(), ['one', '- a', 'two', '- b', '- c'])
}))

test('an empty list that calls itself complete: folders, not Ungrouped', withTree({
  sessions: [session('a', '/r/one'), session('b', '/r/two')], workspaces: { items: [] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['one 1', '- a', 'two 1', '- b'])
}))

test('a session its workspace does not list yet stands in the nearest workspace at or above its folder', withTree({
  sessions: [session('new', '/r/one'), session('deep', '/r/one/in/sub'), session('inner', '/r/one/x/y'), session('like', '/r/one-more'), session('a', '/r/one')],
  workspaces: { items: [work('one', '/r/one', ['a']), work('x', '/r/one/x', [])] },
}, async (tree) => {
  const shown = tree.shown()
  assert.deepEqual(shown.slice(-2), ['one-more 1', '- like'], 'a name that only begins alike is another folder')
  assert.deepEqual(['new', 'deep', 'inner', 'a'].map(tree.ownerOf), ['one', 'one', 'x', 'one'])
  assert.deepEqual(shown.filter((r) => ['- new', '- deep', '- a'].includes(r)), ['- new', '- deep', '- a'], 'what is not listed yet comes first')
}))

test('a workspace that lists a session keeps it, wherever its folder is', withTree({
  sessions: [session('a', '/r/two')], workspaces: { items: [work('one', '/r/one', ['a']), work('two', '/r/two', [])] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['one', '- a', 'two'])
}))

test('without a folder a session is Ungrouped; a subagent is no row anywhere', withTree({
  sessions: [session('loose'), session('sub', '/r/one', { origin: 'subagent' })], workspaces: { items: [work('one', '/r/one', [])] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['one', 'group.ungrouped 1', '- loose'])
}))

test('a folder block closes and opens on its own', withTree({
  sessions: [session('a', '/r/one'), session('b', '/r/two')], workspaces: { items: [] },
}, async (tree) => {
  await tree.fire(tree.block('folder:/r/one'), 'click')
  assert.deepEqual(tree.shown(), ['one 1', 'two 1', '- b'])
  await tree.fire(tree.block('folder:/r/one'), 'click')
  assert.deepEqual(tree.shown(), ['one 1', '- a', 'two 1', '- b'])
}))

test('loading has an end: then the sessions, a message and a button; a late list still corrects it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await withTree({ sessions: [session('a', '/r/one'), session('b', '/r/two')], workspaces: PENDING }, async (tree) => {
      assert.deepEqual(tree.shown(), ['(workspaces.loading)'])
      await tree.act(() => mock.timers.tick(34000))
      assert.deepEqual(tree.shown(), ['(workspaces.loading)'])
      await tree.act(() => mock.timers.tick(1000))
      assert.deepEqual(tree.shown(), ['(workspaces.lateworkspaces.reload)', 'one 1', '- a', 'two 1', '- b'])
      assert.equal(tree.block('workspaces-late').querySelector('button').textContent, 'workspaces.reload')
      await tree.set({ items: ALL, phase: 'ready', state: 'idle' })
      assert.deepEqual(tree.shown(), ['one', '- a', 'two', '- b'])
    })()
  } finally { mock.timers.reset() }
})

test('a stream that failed says so at once and keeps what is there', withTree({
  sessions: [session('a', '/r/one'), session('b', '/r/two')], workspaces: { ...PENDING, state: 'error' },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['(workspaces.lateworkspaces.reload)', 'one 1', '- a', 'two 1', '- b'])
  await tree.set({ items: ALL, phase: 'ready', state: 'error' })
  assert.deepEqual(tree.shown(), ['(workspaces.lateworkspaces.reload)', 'one', '- a', 'two', '- b'])
}))

test('a short loss of the connection keeps the last list without a message', withTree({
  sessions: [session('a', '/r/one'), session('b', '/r/two')], workspaces: { items: ALL, state: 'loading' },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['one', '- a', 'two', '- b'])
}))

// For a security reader: the grouping is made of what this page already has. It adds no session and no name of its own.
test('only sessions the page was given are drawn, and only their own folders are named', withTree({
  sessions: [session('mine', '/r/one/sub'), session('also', '/r/two'), session('old', '/r/old')],
  workspaces: { items: [work('one', '/r/one', ['withheld'])], archivedSessionIds: ['old'] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['one', '- mine', 'two 1', '- also'], 'an id without a session is no row; an archived session brings no folder')
  const { byId } = tree.lists.sessions.getSnapshot()
  await tree.act(() => tree.lists.sessions.set({ ...tree.lists.sessions.getSnapshot(), ids: ['mine'], byId: { mine: byId.mine } }))
  assert.deepEqual(tree.shown(), ['one', '- mine'])
  assert.ok(!tree.window.document.body.innerHTML.includes('/r/two'), 'a session taken away takes its folder with it')
}))
