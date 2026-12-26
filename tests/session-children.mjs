// harness-control#2855: child sessions nested under their parent, in the whole
// shipped plugin. Fixtures in the shape of the projection `workainSession/origin`
// that session-messenger sends. The forest itself: tests/nesting.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { HREF, mountTree } from './tree-dom.mjs'

let clock = 1000
const session = (id, parent, { depth = 1, ...more } = {}) => ({
  id, title: id, displayTitle: id, updatedAt: clock++,
  ...more,
  projectionValues: {
    'betterWorkspace/titleSource': 'user',
    ...(parent === undefined ? {} : { 'workainSession/origin': parent === null ? null : { parentSessionId: parent, depth } }),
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
    /** The arrow before the title: keyboard and words. */
    toggle: (id) => tree.row(id).querySelector('.bw-kids-arrow'),
    /** The number beside it, for the mouse. */
    number: (id) => tree.row(id).querySelector('.bw-kids'),
    open: (id) => tree.fire(tree.toggle(id), 'click'),
    dot: (id) => { const dot = tree.row(id).querySelector('.bw-kids-state [data-state]'); return dot && dot.dataset.state },
    /** Rows whose title makes room for the arrows and numbers of others. */
    lined: () => [...doc.querySelectorAll('.bw-lined')].map(keyOf),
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
const OPEN = { retainedBy: { mainView: 1 } }
const groupsOf = (tree) => [...tree.window.document.querySelectorAll('.bw-sgroup-row')].map((el) => el.querySelector('.bw-row-label').textContent + ' ' + el.querySelector('.bw-row-count').textContent)
const FAMILY = () => [session('p'), session('a', 'p'), session('b', 'p'), session('x')]

/* ------------------------- without the projection ------------------------- */

test('without the projection the tree is the one it always was', withTree({
  sessions: [session('g/one'), session('two'), session('three')], workspaces: { pinnedSessionIds: ['three'] },
}, async (tree) => {
  const html = () => tree.window.document.getElementById('root').innerHTML
  assert.deepEqual(tree.shown(), ['.g/one', 'three', 'two'])
  assert.doesNotMatch(html().replace(/<style>.*?<\/style>/s, ''), /bw-kids|bw-lined|bw-row-end|bw-started-by|bw-elsewhere/)
  assert.equal(tree.row('two').hasAttribute('aria-expanded'), false)
  // An explicit null, what an ordinary session carries, is the same thing.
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
  assert.deepEqual(groupsOf(tree), ['g 3'], 'no group "other"; the child counts where it is shown')
  await tree.open('g/p')
  assert.deepEqual(tree.shown(), ['g/p', '.other/deep/a', 'g/x'])
  assert.equal(tree.title('other/deep/a').textContent, 'a')
}))

test('title groups: a collapsed group shows the status of the children in it, not of second rows', withTree({
  sessions: [session('g/p'), session('a', 'g/p'), session('far', 'g/p')], spaces: { W: ['g/p', 'a'], V: ['far'] },
  statuses: new Map([['far', { pendingInteraction: { kind: 'approval' } }]]),
}, async (tree) => {
  const group = () => tree.window.document.querySelector('.bw-sgroup-row')
  const pulse = () => { const dot = group().querySelector('.bw-pulse [data-state]'); return dot && dot.dataset.state }
  await tree.fire(group(), 'click')
  assert.deepEqual(tree.shown(), ['far'])
  assert.equal(pulse(), null, 'the session that waits shows it in its own workspace')
  await tree.act(() => tree.lists.statuses.set(new Map([['a', { pendingInteraction: { kind: 'approval' } }]])))
  assert.equal(pulse(), 'warning')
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

test('row limit: with running sessions counted in, a parent of one is protected like the session itself', withTree({
  sessions: [session('p'), session('x'), session('z'), session('a', 'z')],
  statuses: new Map([['a', { running: true }]]),
}, async (tree) => {
  await tree.act(() => { tree.actions.setPref('countActiveSessions', true); tree.actions.setPref('sessionLimit', 1) })
  assert.deepEqual(tree.shown(), ['z'], 'it uses the one place')
  await tree.act(() => tree.lists.statuses.set(new Map()))
  assert.deepEqual(tree.shown(), ['p'])
}))

test('age filter: an old child leaves the forest, an old parent leaves a marked child', withTree({
  sessions: [
    session('p', undefined, { updatedAt: Date.now() }), session('new', 'p', { updatedAt: Date.now() }), session('old', 'p'),
    session('q'), session('kid', 'q', { updatedAt: Date.now() }),
    session('u', undefined, { updatedAt: Date.now() }), session('oldloose', 'u'), session('loose', 'u', { updatedAt: Date.now() }),
  ],
  spaces: { W: ['p', 'new', 'old', 'q', 'kid'] },
}, async (tree) => {
  assert.equal(tree.number('p').textContent, '2')
  assert.equal(tree.number('u').textContent, '2')
  await tree.act(() => tree.actions.setPref('sessionAgeDays', 7))
  assert.equal(tree.number('p').textContent, '1')
  assert.equal(tree.number('u').textContent, '1')
  assert.deepEqual(tree.shown(), ['.p', '.kid', 'u'])
  assert.equal(tree.mark('kid'), 'children.startedBy q')
}))

test('collapse: closed by default, with a count and the strongest status dot', withTree({
  sessions: [...FAMILY(), session('c', 'a')],
  statuses: new Map([['b', { running: true }], ['c', { pendingInteraction: { kind: 'approval' } }]]),
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.equal(tree.number('p').textContent, '3')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'p · children.count 3 · children.waiting')
  assert.equal(tree.toggle('p').title, 'children.count 3 · children.waiting', 'the tooltip is seen beside the title and does not repeat it')
  assert.equal(tree.number('p').title, tree.toggle('p').title, 'on the number too')
  assert.equal(tree.toggle('p').getAttribute('aria-expanded'), 'false')
  assert.equal(tree.row('p').getAttribute('aria-expanded'), 'false')
  assert.equal(tree.dot('p'), 'warning')
  await tree.act(() => tree.lists.statuses.set(new Map([['b', { running: true }]])))
  assert.equal(tree.dot('p'), 'ongoing')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'p · children.count 3 · status.running')
  await tree.act(() => tree.lists.statuses.set(new Map([['c', { completionUnread: true }]])))
  assert.equal(tree.dot('p'), 'done')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'p · children.count 3 · status.completed')
  await tree.open('p')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'p · children.count 3', 'open, the rows say it')
  assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'], 'every level opens on its own')
  assert.equal(tree.dot('p'), null, 'the open rows show their own')
  assert.equal(tree.dot('a'), 'done')
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.deepEqual(tree.took(), [], 'the toggle never opens a session')
}))

test('collapse: arrow, number and title follow each other in the page; the arrow is the only control for the keyboard, the number does the same for the mouse', withTree({
  sessions: FAMILY(),
}, async (tree) => {
  const row = tree.row('p')
  assert.ok(tree.toggle('p').nextElementSibling === tree.number('p') && tree.number('p').nextElementSibling === tree.title('p'), 'Tab goes the way the eye does')
  assert.equal(tree.window.document.querySelectorAll('.bw-session-row [tabindex]:not([tabindex="0"]):not([tabindex="-1"])').length, 0, 'no order by numbers')
  assert.equal(tree.toggle('p').tagName, 'BUTTON', 'Enter and Space are the browser\'s')
  assert.equal(tree.toggle('p').tabIndex, 0)
  assert.equal(tree.number('p').getAttribute('aria-hidden'), 'true')
  assert.equal(tree.number('p').tabIndex, -1)
  assert.equal(row.querySelectorAll('[aria-expanded]').length, 1)
  for (const control of [tree.toggle('p'), tree.number('p')]) {
    await tree.fire(control, 'click'); assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'])
    assert.equal(tree.toggle('p').getAttribute('aria-expanded'), 'true')
    assert.ok(tree.toggle('p').querySelector('.bw-chevron-open'))
    await tree.fire(control, 'click'); assert.deepEqual(tree.shown(), ['p', 'x'])
    assert.ok(!tree.toggle('p').querySelector('.bw-chevron-open'))
  }
  assert.ok(!tree.toggle('x') && !tree.number('x'), 'a row without children has neither')
}))

test('collapse: status dot, arrow, number and title are drawn in this order, and titles line up', withTree({
  sessions: FAMILY(), statuses: new Map([['p', { running: true }], ['a', { running: true }]]),
}, async (tree) => {
  const drawn = () => [...tree.row('p').children].map((el) => el.className.split(' ').find((name) => name !== 'bw-row-label'))
  assert.deepEqual(drawn().slice(0, 4), ['bw-row-icon', 'bw-kids-arrow', 'bw-kids', 'bw-title'])
  assert.ok(drawn().indexOf('bw-kids-state') > drawn().indexOf('bw-title'), 'the dot of the children cannot move the title')
  assert.ok(drawn().indexOf('bw-kids-state') < drawn().indexOf('bw-row-end'))
  await tree.pickMenu('x', 'select'); assert.deepEqual(drawn().slice(0, 5), ['bw-select-box', 'bw-row-icon', 'bw-kids-arrow', 'bw-kids', 'bw-title'])
  // jsdom has no layout, so in numbers: what arrow and number add before the title is what the other rows get as a margin.
  const css = [...tree.window.document.querySelector('style').textContent.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, at, rules]) => [at.trim(), rules])
  const px = (at, name) => (new RegExp('(?:^|;)' + name + ':([^;]+)').exec(css.find(([own, rules]) => own === at && rules.includes(name + ':'))[1])[1]).split(' ').reduce((sum, value) => sum + parseFloat(value), 0)
  const gap = px('.bw-row', 'gap')
  assert.equal(px('.bw-kids-arrow', 'margin-inline') + px('.bw-kids-arrow', 'width') + gap + px('.bw-kids', 'margin-inline') + px('.bw-kids', 'min-width') + gap, px('.bw-lined>.bw-row-icon', 'margin-inline-end'))
  // Arrow and number answer over the whole height of the row, 6px above and below the 20px of the number.
  assert.deepEqual(css.filter(([at]) => /^\.bw-kids(-arrow)?::after/.test(at)), [['.bw-kids-arrow::after,.bw-kids::after', 'content:"";position:absolute'], ['.bw-kids-arrow::after', 'inset-block:0;inset-inline:-2px 0'], ['.bw-kids::after', 'inset-block:calc(10px - var(--bw-session-h,32px) / 2);inset-inline:0']])
  // A finger also gets the status dot: 26px back, and the indentation, is the edge of the row. The arrow comes later in the page, so it lies above the dot.
  assert.match(css.map((rule) => rule.join('|')).join('\n'), /\.bw-row:not\(\.bw-selecting\)>\.bw-kids-arrow::after\|inset-inline:calc\(-26px - var\(--bw-indent,0px\)\) 0/)
  assert.ok(tree.row('p').querySelector('.bw-row-icon').compareDocumentPosition(tree.toggle('p')) & tree.window.Node.DOCUMENT_POSITION_FOLLOWING)
}))

test('collapse: the row of a parent is named by its parts, with the title once', withTree({
  sessions: [...FAMILY(), session('g', 'a')], statuses: new Map([['p', { running: true }], ['b', { running: true }]]), workspaces: { pinnedSessionIds: ['p'] },
}, async (tree) => {
  await tree.open('p')
  const parts = (id) => tree.row(id).getAttribute('aria-labelledby').split(' ').map((part) => tree.window.document.getElementById(part))
  const names = (id) => parts(id).filter(Boolean).map((el) => el.className.split(' ').at(-1))
  assert.deepEqual(names('p'), ['bw-row-icon', 'bw-title', 'bw-kids', 'bw-row-end'])
  assert.deepEqual(names('a'), ['bw-row-icon', 'bw-title', 'bw-kids', 'bw-row-end'])
  assert.ok(parts('a').filter(Boolean).every((el) => tree.row('a').contains(el)), 'its own parts, not those of another row')
  assert.equal(tree.number('p').getAttribute('aria-label'), 'children.count 3')
  // Whatever the row shows, except the arrow, which carries the title a second time, and the dots, which the words describe.
  const outside = (id) => [...tree.row(id).children].filter((el) => !parts(id).includes(el)).map((el) => el.className.split(' ')[0])
  assert.deepEqual(outside('p'), ['bw-kids-arrow'])
  assert.equal(tree.row('x').getAttribute('aria-labelledby'), null, 'a row without children is named by its content, as before')
  assert.equal(tree.row('x').querySelectorAll('[id]').length, 0)
}))

test('collapse: while the dot of the children is shown, what comes up under the mouse takes no place from it', withTree({
  sessions: [...FAMILY(), session('k', 'x')], statuses: new Map([['a', { running: true }]]), workspaces: { pinnedSessionIds: ['p', 'x'] },
  services: () => ({ uiWorkspace: { openSession() {}, archiveSession: async () => {}, pinSession: async () => {}, unpinSession: async () => {} } }),
}, async (tree) => {
  // jsdom knows no hover. Here the mouse only changes what is seen: buttons, time and pin lie in one cell that is as wide as the widest.
  const css = [...tree.window.document.querySelector('style').textContent.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, at, rules]) => [at.trim(), rules])
  assert.deepEqual(css.filter(([at]) => /:hover|\.menu-open/.test(at) && at.includes('bw-row-end-steady')).map(([, rules]) => rules), ['visibility:visible', 'visibility:hidden'])
  // The rule for all rows takes time and pin away then. A stronger one holds them.
  const holds = (name, value) => css.some(([at, rules]) => at.includes('.bw-row-end-steady ' + name) && !/:hover/.test(at) && rules === 'display:' + value)
  assert.ok(holds('.bw-row-time', 'inline') && holds('.bw-pin-indicator', 'inline-flex'))
  assert.ok(css.some(([at, rules]) => at === '.bw-row-end-steady>*' && rules === 'grid-area:1/1'))
  assert.ok(css.some(([at, rules]) => at === '.bw-row-end-steady>.bw-row-rest' && /^display:flex(;|$)/.test(rules)), 'time and pin mark stay side by side')
  const style = (id, name) => tree.window.getComputedStyle(tree.row(id).querySelector(name))
  assert.equal(tree.dot('p'), 'ongoing')
  assert.deepEqual([style('p', '.bw-row-end').display, style('p', '.bw-row-actions').display, style('p', '.bw-row-actions').visibility], ['grid', 'flex', 'hidden'])
  assert.ok(tree.row('p').querySelector('.bw-row-rest>.bw-row-time') && tree.row('p').querySelector('.bw-row-rest>.bw-pin-indicator'))
  assert.equal(tree.row('p').querySelector('.bw-kids-state').nextElementSibling, tree.row('p').querySelector('.bw-row-end'), 'the dot stands right before that place')
  assert.deepEqual([tree.dot('x'), style('x', '.bw-row-end').display, style('x', '.bw-row-actions').display], [null, 'contents', 'none'], 'without the dot the title keeps the room')
  // The buttons stay the same elements when the dot goes, so that nothing open in them closes.
  const buttons = tree.row('p').querySelector('.bw-row-actions')
  await tree.open('p')
  assert.deepEqual([tree.dot('p'), style('p', '.bw-row-end').display], [null, 'contents'])
  assert.equal(tree.row('p').querySelector('.bw-row-actions'), buttons)
  assert.equal(tree.row('a').querySelector('.bw-row-end'), null, 'a row without children has no such place')
}))

test('collapse: the arrow is heard before the title, so it names the session, as text', withTree({
  sessions: FAMILY().map((s) => (s.id === 'p' ? { ...s, title: 'Say "hi" <b>now &amp;', displayTitle: 'Say "hi" <b>now &amp;' } : s)),
}, async (tree) => {
  assert.equal(tree.title('p').textContent, 'Say "hi" <b>now &amp;')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'Say "hi" <b>now &amp; · children.count 2')
  assert.equal(tree.row('p').querySelector('b'), null)
  await tree.open('p')
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'Say "hi" <b>now &amp; · children.count 2', 'open or closed is said by aria-expanded')
  assert.equal(tree.toggle('p').getAttribute('aria-expanded'), 'true')
}))

test('collapse: a click on the dot of the children opens the session, like the rest of the row', withTree({
  sessions: FAMILY(), statuses: new Map([['a', { running: true }]]),
}, async (tree) => {
  await tree.fire(tree.row('p').querySelector('.bw-kids-state'), 'click')
  assert.deepEqual([tree.took().length, tree.shown()], [1, ['p', 'x']])
}))

test('titles make room only in a list in which a session has children, each list for itself', withTree({
  sessions: [...FAMILY(), session('v'), session('w'), session('loose')], spaces: { W: ['p', 'a', 'b', 'x'], V: ['v', 'w'] },
}, async (tree) => {
  assert.deepEqual(tree.lined(), ['x'], 'not the other workspace, not the sessions without one')
  await tree.open('p'); assert.deepEqual(tree.lined(), ['a', 'b', 'x'], 'the children line up among themselves'); await tree.open('p')
  // A child in another workspace makes its parent a parent, and nothing of its own list.
  const list = tree.lists.sessions.getSnapshot()
  await tree.act(() => tree.lists.sessions.set({ ...list, byId: { ...list.byId, w: session('w', 'loose') } }))
  assert.deepEqual(tree.lined(), ['x']); assert.ok(tree.toggle('loose'))
  await tree.act(() => tree.lists.sessions.set({ ...list, byId: { ...list.byId, extra: session('extra'), w: session('w', 'loose') }, ids: [...list.ids, 'extra'] }))
  assert.deepEqual(tree.lined(), ['x', 'extra'], 'sessions without a workspace are a list like any other')
}))

test('titles line up inside a title group too', withTree({ sessions: [session('g/p'), session('a', 'g/p'), session('g/y'), session('z')] }, async (tree) => {
  assert.deepEqual(tree.lined(), ['g/y', 'z'])
}))

test('titles keep their place while things open and close, and only what the filters show counts', withTree({
  sessions: [session('x', undefined, { updatedAt: Date.now() }), session('y', undefined, { updatedAt: Date.now() }), session('g/p'), session('a', 'g/p')],
}, async (tree) => {
  const group = () => tree.window.document.querySelector('.bw-sgroup-row')
  assert.deepEqual(tree.lined(), ['x', 'y'])
  await tree.fire(group(), 'click'); assert.deepEqual(tree.shown(), ['x', 'y']); assert.deepEqual(tree.lined(), ['x', 'y'], 'the parent is in a closed group')
  await tree.act(() => tree.actions.setPref('sessionLimit', 1)); assert.deepEqual([tree.shown().length, tree.lined().length], [1, 1], 'the parent may lie behind "show more"')
  await tree.act(() => tree.actions.setPref('sessionLimit', 0)); await tree.search('x'); assert.deepEqual(tree.lined(), [], 'a search shows no arrows'); await tree.search('')
  assert.deepEqual(tree.lined(), ['x', 'y'])
  await tree.act(() => tree.actions.setPref('sessionAgeDays', 7)); assert.deepEqual(tree.lined(), [], 'too old to be shown')
  await tree.act(() => tree.actions.setPref('sessionAgeDays', 0)); assert.deepEqual(tree.lined(), ['x', 'y'])
  await tree.set({ archivedSessionIds: ['g/p', 'a'] }); assert.deepEqual(tree.lined(), [], 'archived and hidden')
  await tree.act(() => tree.actions.setArchivedFilter('show')); assert.deepEqual(tree.lined(), ['x', 'y'], 'archived and shown')
}))

test('collapse: while sessions are being selected, the arrow and the number still only open and close', withTree({
  sessions: FAMILY(),
}, async (tree) => {
  await tree.pickMenu('x', 'select')
  assert.ok(tree.row('p').querySelector('.bw-select-box'))
  await tree.fire(tree.toggle('p'), 'click'); assert.deepEqual(tree.shown(), ['p', '.a', '.b', 'x'])
  await tree.fire(tree.number('p'), 'click'); assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.equal(tree.row('p').hasAttribute('aria-selected'), false)
  assert.deepEqual(tree.took(), [])
}))

test('collapse: running subagents of a child count as running', withTree({
  sessions: [...FAMILY(), session('y'), session('sub', undefined, { origin: 'subagent', parentId: 'a', running: true })],
  spaces: { W: ['p', 'a', 'b', 'x', 'y'] },
}, async (tree) => {
  assert.equal(tree.dot('p'), 'ongoing')
  await tree.act(() => tree.actions.setPref('sessionLimit', 1))
  await tree.set({ items: [work('W', ['x', 'y', 'b', 'p', 'a'])] })
  assert.deepEqual(tree.shown(), ['p', 'x'], 'and keep the parent on screen')
}))

test('collapse: a closed parent says that the open session is inside, and does not open by itself', withTree({
  sessions: [session('p'), session('a', 'p'), session('c', 'a', OPEN), session('x')],
}, async (tree) => {
  const marked = () => [...tree.window.document.querySelectorAll('.bw-kids-current')].map((el) => el.closest('[data-row-key]').dataset.rowKey.slice(8))
  assert.deepEqual(tree.shown(), ['p', 'x'])
  assert.deepEqual(marked(), ['p'])
  assert.equal(tree.toggle('p').getAttribute('aria-label'), 'p · children.count 2 · children.current')
  assert.equal(tree.row('p').classList.contains('bw-row-current'), false, 'it is not the open session itself')
  await tree.open('p')
  assert.deepEqual(marked(), ['a'], 'the closest closed parent on screen')
  await tree.open('a')
  assert.deepEqual(marked(), [])
  assert.equal(tree.row('c').classList.contains('bw-row-current'), true)
}))

test('screen readers: nested rows say their level, all others have none', withTree({
  sessions: [...FAMILY(), session('c', 'a'), session('far', 'p')], spaces: { W: ['p', 'a', 'b', 'x', 'c'], V: ['far'] },
}, async (tree) => {
  const levels = () => Object.fromEntries([...tree.window.document.querySelectorAll('[aria-level]')].map((el) => [el.dataset.rowKey.slice(8), el.getAttribute('aria-level')]))
  assert.deepEqual(levels(), {})
  await tree.open('p')
  await tree.open('a')
  assert.deepEqual(levels(), { a: '2', c: '3', b: '2', 'far@p': '2' })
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

test('search: the number on a title group counts the rows it shows', withTree({
  sessions: [session('g/boss'), session('needle', 'g/boss'), session('hay', 'g/boss'), session('hay2', 'hay'), session('needle far', 'g/boss')],
  spaces: { W: ['g/boss', 'needle', 'hay', 'hay2'], V: ['needle far'] },
}, async (tree) => {
  assert.deepEqual(groupsOf(tree), ['g 4'])
  await tree.search('needle')
  assert.deepEqual(tree.shown().sort(), ['..needle', '..needle far@g/boss', '.g/boss', 'needle far'])
  assert.deepEqual(groupsOf(tree), ['g 2'], 'without the second row, as always')
  await tree.search('boss')
  assert.deepEqual(groupsOf(tree), ['g 1'])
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

test('archived-only view: no nesting in the Ungrouped block', withTree({
  sessions: FAMILY(), spaces: { W: [] }, workspaces: { archivedSessionIds: ['p', 'a'] },
}, async (tree) => {
  await tree.act(() => tree.actions.setArchivedFilter('only'))
  assert.deepEqual(tree.shown().sort(), ['a', 'p'])
  assert.equal(tree.toggle('p'), null)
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
  assert.equal(tree.number('p').textContent, '2')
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
  assert.equal(tree.number('p').textContent, '1')
  assert.equal(tree.dot('p'), 'done')
  await tree.open('a')
  assert.deepEqual(tree.shown(), ['a', '.c', 'p', 'x'], 'its own children stay under it')
  await tree.set({ pinnedSessionIds: ['a', 'p'] })
  assert.deepEqual(tree.shown(), ['p', 'a', '.c', 'x'], 'both pinned: each has its own row')
  assert.equal(tree.mark('a'), 'children.startedBy p')
  await tree.set({ pinnedSessionIds: [] })
  assert.deepEqual(tree.shown(), ['p', 'x'], 'unpinned, the child is back under its parent')
  assert.equal(tree.number('p').textContent, '3')
  assert.equal(tree.dot('p'), 'warning')
}))

test('pinned: a child in another workspace changes nothing about its second row', withTree({
  sessions: [session('p'), session('x'), session('y'), session('far', 'p')],
  spaces: { W: ['p', 'x'], V: ['y', 'far'] }, workspaces: { pinnedSessionIds: ['far'] },
}, async (tree) => {
  await tree.open('p')
  assert.deepEqual(tree.shown(), ['p', '.far@p', 'x', 'far', 'y'])
  assert.equal(tree.number('p').textContent, '1')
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
  for (const [name, control] of [['arrow', tree.toggle('p')], ['number', tree.number('p')]]) {
    for (const [type, init] of [['click', {}], ['click', { ctrlKey: true }], ['auxclick', { button: 1 }], ['dblclick', {}]]) await tree.fire(control, type, init)
    assert.deepEqual(tree.took(), [], 'the ' + name + ' opens no session and no window')
    assert.ok(!tree.window.document.querySelector('[data-modal]'), 'and does not rename')
  }
}))

/* ------------------------------- two levels ------------------------------- */

// p (a person's) -> c -> g, g2, and x beside them.
const TWO = () => [session('p'), session('c', 'p'), session('g', 'c', { depth: 2 }), session('g2', 'c', { depth: 2 }), session('x')]
const asks = (id) => new Map([[id, { pendingInteraction: { kind: 'approval' } }]])
const count = (tree, id) => tree.number(id).textContent

test('a grandchild is shown two deep, each level opens by itself', withTree({ sessions: TWO() }, async (tree) => {
  assert.deepEqual(tree.shown(), ['p', 'x'])
  await tree.open('p'); assert.deepEqual(tree.shown(), ['p', '.c', 'x'])
  await tree.open('c'); assert.deepEqual(tree.shown(), ['p', '.c', '..g', '..g2', 'x'])
  assert.equal(tree.toggle('g'), null)
  await tree.open('p'); assert.deepEqual(tree.shown(), ['p', 'x'])
  await tree.open('p'); assert.deepEqual(tree.shown(), ['p', '.c', '..g', '..g2', 'x'], 'the inner level is still open')
}))

test('count and status of a grandchild on closed parents, in the order of their strength', withTree({ sessions: TWO(), statuses: asks('g') }, async (tree) => {
  assert.deepEqual([count(tree, 'p'), tree.dot('p')], ['3', 'warning'], 'both levels count')
  await tree.open('p')
  assert.deepEqual([tree.dot('p'), count(tree, 'c'), tree.dot('c')], [null, '2', 'warning'], 'only a closed parent has the dot')
  await tree.open('c'); assert.equal(tree.dot('c'), null)
  await tree.open('c'); await tree.open('p')
  await tree.act(() => tree.lists.statuses.set(new Map([['g2', { running: true }]]))); assert.equal(tree.dot('p'), 'ongoing')
  await tree.act(() => tree.lists.statuses.set(new Map())); assert.equal(tree.dot('p'), null)
}))

test('rows from the list only, as after a reload or a restart of the Host, and a parent that arrives later', withTree({ sessions: TWO() }, async (tree) => {
  await tree.open('p'); await tree.open('c')
  const full = tree.lists.sessions.getSnapshot()
  // The repair of the stored rows has not reached the grandchild yet: it stands alone, and nests with the next list.
  const without = { ...full.byId.g, projectionValues: { 'betterWorkspace/titleSource': 'user' } }
  await tree.act(() => tree.lists.sessions.set({ ...full, byId: { ...full.byId, g: without } }))
  assert.deepEqual(tree.shown(), ['p', '.c', '..g2', 'g', 'x'])
  await tree.act(() => tree.lists.sessions.set(full))
  assert.deepEqual(tree.shown(), ['p', '.c', '..g', '..g2', 'x'])
}))

test('a new page with the saved view shows the same', async () => {
  let saved
  await withTree({ sessions: TWO() }, async (tree) => { await tree.open('p'); await tree.open('c'); saved = structuredClone(tree.view()) })()
  await withTree({ sessions: TWO(), saved }, async (tree) => { assert.deepEqual(tree.shown(), ['p', '.c', '..g', '..g2', 'x']) })()
})

test('the open grandchild marks its closed parents', withTree({ sessions: TWO().map((s) => (s.id === 'g' ? { ...s, ...OPEN } : s)) }, async (tree) => {
  assert.ok(tree.toggle('p').classList.contains('bw-kids-arrow-current'))
  await tree.open('p'); assert.ok(tree.toggle('c').classList.contains('bw-kids-arrow-current'))
}))

/* ---------------- chats started from a start page (#3069) ---------------- */

const started = (id, parent, more = {}) => {
  const made = session(id, undefined, more)
  return { ...made, projectionValues: { ...made.projectionValues, 'workainLanding/origin': { parentSessionId: parent, depth: 1 } } }
}
const BLANK = { blank: true }

test('start page: a blank parent stays under its visible child, and one without children does not', withTree({
  sessions: [session('start', undefined, BLANK), started('a', 'start'), started('b', 'start'), session('empty', undefined, BLANK), session('x')],
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['start', 'x'])
  assert.equal(tree.number('start').textContent, '2')
  await tree.open('start')
  assert.deepEqual(tree.shown(), ['start', '.a', '.b', 'x'])
  await tree.fire(tree.row('start'), 'click')
  assert.ok(tree.calls.includes('open:start'), 'the row opens the start page again')
}))

test('start page: archived children keep a blank parent only where archived rows are shown', withTree({
  sessions: [session('start', undefined, BLANK), started('a', 'start'), session('x')], workspaces: { archivedSessionIds: ['a'] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['x'])
  await tree.act(() => tree.actions.setArchivedFilter('show'))
  assert.deepEqual(tree.shown(), ['start', 'x'])
  await tree.act(() => tree.actions.setArchivedFilter('only'))
  assert.deepEqual(tree.shown(), ['a'])
}))

test('start page: the archive filter still hides the parent', withTree({
  sessions: [session('start', undefined, BLANK), started('a', 'start')], workspaces: { archivedSessionIds: ['start'] },
}, async (tree) => {
  assert.deepEqual(tree.shown(), ['a'])
}))

test('start page: a child this person does not get, a pinned and an old one leave no empty row', withTree({
  // The Host leaves out what a person may not see: 'secret' is in no list.
  sessions: [
    session('s1', undefined, BLANK), session('s2', undefined, BLANK), started('pin', 's2', { updatedAt: Date.now() }),
    session('s3', undefined, BLANK), started('old', 's3'),
  ],
  spaces: { W: ['s1', 'secret', 's2', 'pin', 's3', 'old'] }, workspaces: { pinnedSessionIds: ['pin'] },
}, async (tree) => {
  // Blank rows stand before the pinned block, as always.
  assert.deepEqual(tree.shown(), ['s3', 'pin'])
  await tree.act(() => tree.actions.setPref('sessionAgeDays', 7))
  assert.deepEqual(tree.shown(), ['pin'])
}))

test('start page: a child in another workspace keeps the blank parent, here and in the ungrouped list', withTree({
  sessions: [session('start', undefined, BLANK), started('far', 'start'), session('loose', undefined, BLANK), started('kid', 'loose')],
  spaces: { W: ['start'], V: ['far'] },
}, async (tree) => {
  assert.equal(tree.number('start').textContent, '1')
  assert.equal(tree.number('loose').textContent, '1')
}))
