// dsh-automation-plugins#45: archiving, restoring and stopping a session with
// its child sessions, in the whole shipped plugin. The Host is a stand-in that
// refuses like dsh and names the work below like session-messenger 0.5.3.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chunk } from './chunks.mjs'
import { mountTree } from './tree-dom.mjs'

const { below, attach, create } = chunk('subtree')
let clock = 1000
const session = (id, parent) => ({
  id, title: 'T-' + id, displayTitle: 'T-' + id, updatedAt: clock++,
  projectionValues: { 'betterWorkspace/titleSource': 'user', ...(parent ? { 'workainSession/origin': { parentSessionId: parent, depth: 1 } } : {}) },
})
// p (a person's) -> c -> g, and d beside c; x stands alone.
const FAMILY = () => [session('p'), session('c', 'p'), session('g', 'c'), session('d', 'p'), session('x')]
const later = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms) })
const refusal = (code, details = {}) => Object.assign(new Error('refused: ' + code), { name: 'WorkspaceArchiveError', rpcError: { code, message: code, details } })

/**
 * @param silent - the Host names no work below, like one with an older session-messenger,
 * @param away - ids in another workspace, which the Host does not name either,
 * @param work - id -> kinds that work there, @param waits - id -> messages in its queue,
 * @param denied - ids nobody may change, @param before - (what, id) => void, runs before each change.
 */
function createHost({ family, work = {}, waits = {}, denied = [], before = () => {}, notice = true, silent = false, away = [] }) {
  const host = { log: [], archived: [], work, waits, denied, notices: [], warned: [] }
  const parents = new Map(family.map((s) => [s.id, s.projectionValues['workainSession/origin']?.parentSessionId]))
  const under = (id) => [...parents.keys()].filter((kid) => { for (let up = parents.get(kid); up; up = parents.get(up)) if (up === id) return true; return false })
  const works = (id) => (host.work[id] || []).length > 0 && !host.archived.includes(id)
  const activity = (id) => {
    const own = (host.work[id] || []).map((kind) => ({ kind, items: kind === 'turn' ? undefined : [{ id: kind + '-1', label: 'L-' + kind }] }))
    const busy = silent ? [] : under(id).filter((at) => works(at) && !away.includes(at))
    if (own.length + busy.length === 0) return []
    const waiting = [id, ...under(id)].flatMap((at) => Array.from({ length: host.waits[at] || 0 }, (_, n) => ({ id: at + n, label: 'T-' + at })))
    return [...own, ...(busy.length ? [{ kind: 'child-session', items: busy.map((at) => ({ id: at, label: 'T-' + at })) }] : []),
      ...(waiting.length ? [{ kind: 'waiting-message', items: waiting }] : [])]
  }
  host.archive = async (id, options = {}) => {
    before('archive', id)
    host.log.push('archive ' + id + (options.stopActivity ? ' stop' : ''))
    await later()
    if (host.denied.includes(id)) throw refusal('remote-access/denied')
    if (host.archived.includes(id)) return
    const found = options.stopActivity ? [] : activity(id)
    if (found.length > 0) throw refusal('workspace/session-active', { activity: found })
    host.archived.push(id); host.work[id] = []
    host.publish()
  }
  host.unarchive = async (id) => {
    host.log.push('restore ' + id)
    await later()
    if (host.denied.includes(id)) throw new Error('denied')
    host.archived = host.archived.filter((at) => at !== id)
    host.publish()
  }
  host.publish = () => {}
  host.remote = {
    cancel: async ({ sessionId }) => {
      host.log.push('cancel ' + sessionId)
      if (host.denied.includes(sessionId)) return { ok: false, error: { code: 'remote-access/denied', message: 'denied' } }
      if (host.gone === sessionId) return { ok: false, error: { code: 'session/not-found', message: 'not attached' } }
      return { ok: true, value: { accepted: true } }
    },
    projections: async ({ sessionId }) => {
      if (host.mute === sessionId) return new Promise(() => {})
      if (host.unreadable === sessionId) throw new Error('unreadable')
      return { ok: true, value: { kind: 'sequenced', values: { inbox: { 'next-turn': Array(host.waits[sessionId] || 0).fill({}), 'next-step': [] } } } }
    },
  }
  // The service like dsh has it: methods on the class, one object for everybody, a proxy per plugin.
  class UiWorkspace {
    openSession() {}
    archiveSession(id, options) { this.itself(); return host.archive(id, options) }
    unarchiveSession(id) { this.itself(); return host.unarchive(id) }
    itself() { if (this !== host.service) throw new Error('not the object that dsh calls') }
  }
  host.service = new UiWorkspace()
  const proxy = new Proxy(host.service, { get: (target, key) => (key === Symbol.for('cordis.original') ? target : Reflect.get(target, key)), set: () => { throw new Error('not through the proxy') } })
  const listeners = []
  /** What dsh's own menu, row button and shortcut do. */
  host.shipped = async (id) => {
    try { await host.service.archiveSession(id) } catch (reason) {
      if (reason.name === 'WorkspaceArchiveError') host.notices.push("dsh's own question")
      else host.warned.push(reason.message)
      return
    }
    let message
    if (notice) for (const listener of listeners) message = await listener(id, () => Promise.resolve(message))
    host.notices.push(message ? message.text : 'archived')
  }
  host.services = (lists) => {
    host.publish = () => lists.workspaces.set({ ...lists.workspaces.getSnapshot(), archivedSessionIds: [...host.archived] })
    return {
      uiWorkspace: proxy, 'remote.session': host.remote,
      on: (name, listener) => { if (name === 'workspace/archive-notice') listeners.push(listener); return () => {} },
      locale: { register: () => () => {}, bind: (ns) => (key, params) => (ns === 'workspace' ? key + (params?.title ? ' ' + params.title : '') : key + (params ? ' ' + Object.values(params).join(' ') : '')) },
    }
  }
  return host
}

const withFamily = ({ family = FAMILY(), statuses, archived = [], ...options }, run) => async () => {
  const host = createHost({ family, ...options })
  host.archived = [...archived]
  const ids = family.map((s) => s.id), { away = [] } = options
  const tree = await mountTree({
    sessions: Object.fromEntries(family.map((s) => [s.id, s])), statuses: statuses && new Map(statuses.map((id) => [id, { running: true }])),
    workspaces: { items: [{ workspaceId: 'W', title: 'W', path: '/fixture/W', sessionIds: ids.filter((id) => !away.includes(id)) }, { workspaceId: 'V', title: 'V', path: '/fixture/V', sessionIds: away }], archivedSessionIds: archived },
    services: host.services,
  })
  const doc = tree.window.document
  const modal = () => doc.querySelector('[data-modal]')
  Object.assign(tree, {
    modal,
    lines: () => [...modal().querySelectorAll('li')].map((el) => el.textContent),
    answer: async (variant) => { await tree.fire(modal().querySelector(`[data-variant="${variant}"]`), 'click'); await tree.settle() },
    /** Until the Host has been quiet for a while. */
    settle: () => tree.act(async () => { for (let seen = -1; seen !== host.log.length;) { seen = host.log.length; await later(25) } }),
    pick: async (id, item) => { await tree.pickMenu(id, item); await tree.settle() },
  })
  try { await run(tree, host) } finally { await tree.close() }
}

/* ------------------------------- archiving ------------------------------- */

test('archives the idle children first, the lowest of them before the others, and the session last', withFamily({}, async (tree, host) => {
  await tree.pick('p', 'archive')
  assert.deepEqual(host.log, ['archive g', 'archive d', 'archive c', 'archive p'])
  assert.ok(!tree.modal(), 'nothing works, so nobody is asked')
  assert.ok(tree.row('x'))
}))

test('a session without children: one plain call, as before', withFamily({}, async (tree, host) => {
  await tree.pick('x', 'archive')
  assert.deepEqual(host.log, ['archive x'])
}))

test('work below: asked before anything changed, with names; "yes" stops and archives everything', withFamily({ work: { c: ['turn'] }, waits: { p: 1, g: 2 }, statuses: ['c'] }, async (tree, host) => {
  await tree.pick('p', 'archive')
  assert.deepEqual(host.log, ['archive c', 'archive p'], 'both refused')
  assert.deepEqual(host.archived, [])
  assert.deepEqual(tree.lines(), ['children.archiveWorking 1 (T-c)', 'children.archiveWaiting 3 (T-p, T-g)'])
  assert.match(tree.modal().textContent, /children\.archiveBelow/)
  assert.doesNotMatch(tree.modal().textContent, /archive\.confirm\.desc/, 'the session itself does not work')
  host.log.length = 0
  await tree.answer('primary')
  assert.deepEqual(host.log, ['archive g', 'archive d', 'archive c stop', 'archive p'], 'only what was named is stopped')
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
  assert.ok(!tree.modal())
}))

test('"no" leaves everything as it was, also what was idle and already archived', withFamily({ work: { c: ['job'] } }, async (tree, host) => {
  // The page does not see a background job, so the idle ones go first here.
  await tree.pick('p', 'archive')
  assert.deepEqual(host.archived, ['g', 'd'])
  assert.deepEqual(tree.lines(), ['children.archiveWorking 1 (T-c)'])
  await tree.answer('outline')
  assert.deepEqual(host.archived, [])
  assert.deepEqual(host.log.slice(-2), ['restore d', 'restore g'])
  assert.ok(!tree.modal())
}))

for (const [answer, archived, log] of [['outline', [], ['restore p']], ['primary', ['p', 'g', 'd', 'c'], ['archive g', 'archive d', 'archive c stop']]]) {
  test(`a Host that names no work below: the session that refused is named, and "${answer === 'primary' ? 'yes' : 'no'}" covers everything`, withFamily({ work: { c: ['turn'] }, statuses: ['c'], silent: true }, async (tree, host) => {
    await tree.pick('p', 'archive')
    assert.deepEqual(host.log, ['archive c', 'archive p'])
    assert.deepEqual(host.archived, ['p'], 'only the check of the session above could say it, and it found nothing')
    assert.deepEqual(tree.lines(), ['children.archiveWorking 1 (T-c)'])
    host.log.length = 0
    await tree.answer(answer)
    assert.deepEqual([host.archived, host.log], [archived, log])
  }))
}

test('children that work in another workspace are named in the same question, and archived with the rest', withFamily({ work: { c: ['turn'], g: ['turn'] }, statuses: ['c', 'g'], away: ['c', 'g'] }, async (tree, host) => {
  await tree.pick('p', 'archive')
  assert.deepEqual(tree.lines(), ['children.archiveWorking 2 (T-g, T-c)'])
  await tree.answer('primary')
  assert.ok(!tree.modal(), 'asked once')
  assert.deepEqual(host.archived, ['p', 'g', 'd', 'c'])
}))

test('the own work of the session is named with the words of dsh', withFamily({ work: { x: ['turn', 'job'] } }, async (tree, host) => {
  await tree.pick('x', 'archive')
  assert.match(tree.modal().textContent, /archive\.confirm\.desc T-x/)
  assert.deepEqual(tree.lines(), ['turn', 'job'])
  await tree.answer('primary')
  assert.deepEqual(host.log, ['archive x', 'archive x stop'])
}))

test('work that began after the question is asked about again, not stopped', withFamily({ work: { c: ['turn'] }, statuses: ['c'] }, async (tree, host) => {
  await tree.pick('p', 'archive')
  host.work.d = ['turn']
  await tree.answer('primary')
  assert.deepEqual(host.archived, ['g'])
  assert.deepEqual(tree.lines(), ['children.archiveWorking 2 (T-c, T-d)'])
  await tree.answer('primary')
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
}))

test('own work that began after the question is asked about too', withFamily({ work: { c: ['turn'] }, statuses: ['c'] }, async (tree, host) => {
  await tree.pick('p', 'archive')
  host.work.p = ['job']
  await tree.answer('primary')
  assert.deepEqual(host.archived, ['g', 'd', 'c'])
  assert.deepEqual(tree.lines(), ['job'])
  await tree.answer('primary')
  assert.equal(host.log.at(-1), 'archive p stop')
}))

test('a child that may not be archived stays with everything above it, and is named with the reason', withFamily({ denied: ['g'] }, async (tree, host) => {
  await tree.pick('p', 'archive')
  assert.deepEqual(host.archived, ['d'])
  assert.deepEqual(host.log, ['archive g', 'archive d'], 'c and p are not even tried')
  assert.match(tree.modal().textContent, /children\.archiveLeft T-g \(refused: remote-access\/denied\)/)
  assert.doesNotMatch(tree.modal().textContent, /T-c|T-p/)
}))

test('a refusal for another reason is no question whether to stop', withFamily({ denied: ['x'] }, async (tree) => {
  await tree.pick('x', 'archive')
  assert.match(tree.modal().textContent, /children\.archiveLeft T-x/)
}))

test('after an interruption the same step finishes the rest', withFamily({ archived: ['g'] }, async (tree, host) => {
  await tree.pick('p', 'archive')
  assert.deepEqual(host.log, ['archive d', 'archive c', 'archive p'], 'nothing twice')
}))

test('a lost answer of the Host does not count as a failure', withFamily({}, async (tree, host) => {
  const { archive } = host
  host.archive = async (...args) => { await archive(...args); throw refusal('gateway/connection-lost') }
  await tree.pick('p', 'archive')
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
  assert.ok(!tree.modal())
}))

test('a second click while it runs changes nothing', withFamily({}, async (tree, host) => {
  await tree.act(() => Promise.all([host.shipped('p'), host.shipped('p')]))
  assert.deepEqual(host.log, ['archive g', 'archive d', 'archive c', 'archive p'])
  assert.deepEqual([host.notices, host.warned], [['archived'], ['archive already in progress']])
  await tree.act(() => host.shipped('p')); assert.equal(host.log.length, 4, 'nor does one after it')
  assert.ok(!tree.modal())
}))

/* ----------------------- dsh's own menu and shortcut ---------------------- */

test("dsh's own menu, row button and shortcut take the children along", withFamily({ work: { c: ['turn'] }, statuses: ['c'] }, async (tree, host) => {
  let done
  await tree.act(async () => { done = host.shipped('p'); await later(60) })
  assert.deepEqual(tree.lines(), ['children.archiveWorking 1 (T-c)'])
  assert.deepEqual(host.notices, [], 'one question, and it is ours')
  await tree.answer('primary'); await done
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
  assert.deepEqual(host.notices, ['archived'])
  // The "undo" of that notice.
  await tree.act(() => host.service.unarchiveSession('p'))
  assert.deepEqual(host.archived, [])
}))

test("\"no\" there ends without a notice", withFamily({ work: { c: ['turn'] }, statuses: ['c'] }, async (tree, host) => {
  let done
  await tree.act(async () => { done = host.shipped('p'); await later(60) })
  await tree.answer('outline'); await done
  assert.deepEqual([host.notices, host.warned, host.archived], [[], ['archive cancelled'], []])
}))

test('who already decided to stop the work gets the call of dsh itself', { timeout: 5000 }, withFamily({ work: { x: ['turn'] } }, async (tree, host) => {
  await tree.act(() => host.service.archiveSession('x', { stopActivity: true }))
  assert.deepEqual(host.log, ['archive x stop'])
}))

test('without the sidebar the call is the one of dsh', async () => {
  const host = createHost({ family: FAMILY() })
  const methods = []
  const detach = attach(host.service, (own) => { methods.push(own); return { archiveSession: async () => 'ours', unarchiveSession: async () => 'ours' } })
  assert.equal(await host.service.archiveSession('x'), 'ours')
  await methods[0].archive('x'); assert.deepEqual(host.log, ['archive x'])
  detach()
  assert.deepEqual(Object.keys(host.service), [], 'the service is as before')
  await host.service.unarchiveSession('x'); assert.deepEqual(host.log, ['archive x', 'restore x'])
})

test('giving the methods back leaves a later change of somebody else alone', () => {
  const service = { archiveSession: () => 'dsh', unarchiveSession: () => 'dsh' }
  const detach = attach(service, () => ({ archiveSession: () => 'ours', unarchiveSession: () => 'ours' }))
  service.archiveSession = () => 'theirs'
  detach()
  assert.deepEqual([service.archiveSession(), service.unarchiveSession()], ['theirs', 'dsh'])
})

/* ----------------------------- waiting messages --------------------------- */

test('waiting messages alone: archived without a question, with a hint in the notice of dsh', withFamily({ waits: { p: 1, g: 1 } }, async (tree, host) => {
  await tree.act(async () => { await host.shipped('p'); await later(150) })
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
  assert.ok(!tree.modal())
  assert.deepEqual(host.notices, ['children.waitingHint 2'])
  assert.ok(!tree.window.document.querySelector('.bw-toast'), 'said once')
}))

test('where dsh shows no notice, the sidebar says it', withFamily({ waits: { x: 2 } }, async (tree) => {
  await tree.pick('x', 'archive'); await tree.act(() => later(150))
  assert.match(tree.window.document.querySelector('.bw-toast').textContent, /children\.waitingHint 2/)
  assert.ok(!tree.modal())
}))

test('no hint without waiting messages, and none after the question that already named them', withFamily({ work: { c: ['turn'] }, waits: { d: 1 }, statuses: ['c'] }, async (tree, host) => {
  await tree.act(async () => { await host.shipped('x'); await later(150) })
  assert.deepEqual(host.notices, ['archived'])
  await tree.pick('p', 'archive'); await tree.answer('primary'); await tree.act(() => later(150))
  assert.equal(host.archived.includes('p'), true)
  assert.ok(!tree.window.document.querySelector('.bw-toast'))
}))

test('a queue that cannot be read, or not in time, does not hold up the archive', { timeout: 5000 }, async () => {
  const host = createHost({ family: FAMILY(), waits: { c: 2, g: 5, d: 5 } })
  host.mute = 'g'; host.unreadable = 'd'
  const origins = new Map([['c', 'p'], ['g', 'c'], ['d', 'p']])
  const flow = create({ read: () => ({ origins, archivedIds: host.archived, works: () => false }), archive: host.archive, unarchive: host.unarchive, remote: () => host.remote, readLimit: 30 })
  const result = await flow.archive('p')
  assert.deepEqual([result.status, result.waiting], ['done', 2])
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
})

/* -------------------------------- restoring ------------------------------- */

test('below: both levels, the nearest first', () => {
  assert.deepEqual([...below(new Map([['c', 'p'], ['g', 'c'], ['d', 'p']]), 'p')], ['c', 'd', 'g'])
  assert.deepEqual([...below(new Map([['a', 'b'], ['b', 'a']]), 'a')], ['b'], 'a circle ends')
})

/** What dsh's own menu, and the "undo" of its notice, call. */
const undo = (tree, host, id) => tree.act(async () => { await host.service.unarchiveSession(id); await later(20) })
const toast = (tree) => tree.window.document.querySelector('.bw-toast')?.textContent ?? ''
/** Somebody does this in another browser: the page sees only the new list. */
const elsewhere = (tree, host, archived) => tree.act(() => { host.archived = archived; host.publish() })

test('"undo" brings back what this archive took along, the session last, and nothing that was archived before', withFamily({}, async (tree, host) => {
  await tree.act(() => host.shipped('d')); await tree.act(() => host.shipped('p'))
  assert.deepEqual(host.archived, ['d', 'g', 'c', 'p'], 'nothing in the order tells d from the others')
  host.log.length = 0; await undo(tree, host, 'p')
  assert.deepEqual([host.log, host.archived], [['restore c', 'restore g', 'restore p'], ['d']])
  assert.match(toast(tree), /children\.stillArchived 1/, 'd')
}))

test('after an archive in two steps "undo" brings back the second step, and the page says what stays from the first', withFamily({ denied: ['c'] }, async (tree, host) => {
  await tree.act(() => host.shipped('p')); assert.deepEqual(host.archived, ['g', 'd'])
  host.denied = []
  await tree.act(() => host.shipped('p')); assert.deepEqual(host.archived, ['g', 'd', 'c', 'p'])
  await undo(tree, host, 'p')
  assert.deepEqual(host.archived, ['g', 'd'])
  assert.match(toast(tree), /children\.stillArchived 2/)
}))

test('the same in another workspace, where the session itself was archived first', withFamily({ work: { c: ['turn'] }, statuses: ['c'], away: ['c', 'g'] }, async (tree, host) => {
  await tree.pick('p', 'archive'); await tree.answer('primary')
  assert.deepEqual(host.archived, ['p', 'g', 'd', 'c'])
  await undo(tree, host, 'p'); assert.deepEqual(host.archived, [])
}))

test('without a record of the archive only the session comes back, and the page says how many below it did not', withFamily({ archived: ['g', 'd', 'c', 'p'] }, async (tree, host) => {
  await tree.act(() => tree.actions.setArchivedFilter('show'))
  await tree.pick('p', 'unarchive')
  assert.deepEqual([host.log, host.archived], [['restore p'], ['g', 'd', 'c']])
  assert.match(toast(tree), /children\.stillArchived 3/)
}))

test('no word about children where none is archived', withFamily({ archived: ['x', 'p'] }, async (tree, host) => {
  await undo(tree, host, 'p'); assert.deepEqual(host.archived, ['x']); assert.equal(toast(tree), '')
}))

test('what somebody restored meanwhile no longer belongs to that archive', withFamily({}, async (tree, host) => {
  const all = ['g', 'd', 'c', 'p']
  await tree.act(() => host.shipped('p')); assert.deepEqual(host.archived, all)
  // One child came back and was archived again on its own.
  await elsewhere(tree, host, ['g', 'c', 'p']); await elsewhere(tree, host, ['g', 'c', 'p', 'd'])
  await undo(tree, host, 'p'); assert.deepEqual(host.archived, ['d'])
  await undo(tree, host, 'd'); await tree.act(() => host.shipped('p')); assert.deepEqual(host.archived, all)
  // The session itself did. Its second archive took nothing along.
  await elsewhere(tree, host, ['g', 'd', 'c']); await elsewhere(tree, host, all)
  await undo(tree, host, 'p'); assert.deepEqual(host.archived, ['g', 'd', 'c'])
}))

test('a list of the Host that comes late does not end the record', withFamily({}, async (tree, host) => {
  const { publish } = host; host.publish = () => {}
  await tree.act(() => host.shipped('p')); await tree.act(() => { tree.lists.workspaces.set({ ...tree.lists.workspaces.getSnapshot() }) })
  host.publish = publish; await tree.act(() => host.publish())
  await undo(tree, host, 'p'); assert.deepEqual(host.archived, [])
}))

test('what could not be restored is named, the others come back; it stays in the archive until it is restored itself', withFamily({}, async (tree, host) => {
  const restore = (id) => tree.act(async () => { await host.service.unarchiveSession(id).catch(() => {}); await later(20) })
  await tree.act(() => host.shipped('p')); host.denied = ['g']
  await restore('p')
  assert.deepEqual(host.archived, ['g'])
  assert.match(tree.modal().textContent, /children\.restoreLeft T-g \(denied\)/)
  host.denied = []
  await restore('p'); assert.deepEqual(host.archived, ['g'], 'the parent is back already, so its archive is over')
  await restore('g'); assert.deepEqual(host.archived, [])
}))

/* ---------------------------- while it runs ------------------------------- */

for (const [what, away] of [['another dialog takes its place', (tree) => tree.pickMenu('x', 'rename')], ['the sidebar closes', (tree) => tree.close()]]) {
  test(`the question goes away because ${what}: the call ends and says what is archived already`, withFamily({ work: { c: ['job'] } }, async (tree, host) => {
    let ended
    await tree.act(async () => { host.service.archiveSession('p').catch((reason) => { ended = reason }); await later(80) })
    assert.deepEqual(host.archived, ['g', 'd']); assert.ok(tree.modal())
    await away(tree); await later(20)
    assert.match(ended.message, /children\.archiveAbandoned 2/)
    assert.deepEqual(host.archived, ['g', 'd'], 'nothing more happens')
    if (what.startsWith('another')) { assert.match(toast(tree), /children\.archiveAbandoned 2/); assert.ok(tree.modal(), 'the other dialog is still there') }
  }))
}

test('a child that is started while the archive runs goes along', async () => {
  const host = createHost({ family: FAMILY() }), origins = new Map([['c', 'p'], ['g', 'c'], ['d', 'p']])
  const flow = create({ read: () => ({ origins, archivedIds: host.archived, works: () => false }), unarchive: host.unarchive, remote: () => null,
    archive: async (id, options) => { await host.archive(id, options); if (id === 'p') origins.set('late', 'c') } })
  assert.equal((await flow.archive('p')).status, 'done')
  assert.deepEqual(host.archived, ['g', 'd', 'c', 'p', 'late'])
  await flow.restore('p'); assert.deepEqual(host.archived, [])
})

test('the list still shows as archived what has just come back: it is not counted as left behind', async () => {
  const host = createHost({ family: FAMILY() }), origins = new Map([['c', 'p'], ['g', 'c'], ['d', 'p']])
  let seen = []
  const flow = create({ read: () => ({ origins, archivedIds: seen, works: () => false }), archive: host.archive, unarchive: host.unarchive, remote: () => null })
  // d was archived on its own before, so it stays.
  await host.archive('d'); seen = ['d']
  await flow.archive('p'); seen = [...host.archived]; flow.noteArchived()
  const { status, archived } = await flow.restore('p')
  assert.deepEqual([status, archived], ['done', 1]); assert.deepEqual(host.archived, ['d'])
})

test('the question goes away when the session itself is archived already: restoring it still brings back what went along', async () => {
  // c starts to work while the archive runs, and this Host does not name work below a session.
  const host = createHost({ family: FAMILY(), silent: true, before: (what, id) => { if (what === 'archive' && id === 'g') host.work.c = ['job'] } }), origins = new Map([['c', 'p'], ['g', 'c'], ['d', 'p']])
  const flow = create({ read: () => ({ origins, archivedIds: host.archived, works: () => false }), archive: host.archive, unarchive: host.unarchive, remote: () => null })
  const question = await flow.archive('p'); assert.equal(question.status, 'ask'); assert.deepEqual(host.archived, ['g', 'd', 'p'])
  assert.deepEqual([...flow.abandon(question)], ['g', 'd', 'p'])
  const { status, archived } = await flow.restore('p')
  assert.deepEqual([status, archived], ['done', 0]); assert.deepEqual(host.archived, [])
})

test('the question goes away before anything is archived: cancelled, and no word about 0 archived sessions', withFamily({ work: { c: ['turn'] }, statuses: ['c'] }, async (tree, host) => {
  let ended
  await tree.act(async () => { host.service.archiveSession('p').catch((reason) => { ended = reason }); await later(80) })
  assert.ok(tree.modal()); assert.deepEqual(host.archived, [])
  await tree.pickMenu('x', 'rename'); await later(20)
  assert.equal(ended.message, 'archive cancelled'); assert.ok(!/archiveAbandoned/.test(toast(tree) || '')); assert.deepEqual(host.archived, [])
}))

/* -------------------------------- stopping -------------------------------- */

test('"stop with child sessions" stops what works, from the top down, and nothing else', withFamily({ statuses: ['p', 'g'] }, async (tree, host) => {
  assert.ok((await tree.menuOf('p')).includes('stop-children'))
  await tree.pick('p', 'stop-children')
  assert.deepEqual(host.log, ['cancel p', 'cancel g'])
  assert.ok(!tree.modal())
}))

test('it is offered only where something works in or below a session with children', withFamily({ statuses: ['g', 'x'] }, async (tree) => {
  assert.ok((await tree.menuOf('p')).includes('stop-children'))
  assert.ok(!(await tree.menuOf('x')).includes('stop-children'), 'no children')
  await tree.act(() => tree.lists.statuses.set(new Map()))
  assert.ok(!(await tree.menuOf('p')).includes('stop-children'), 'nothing works')
}))

test('what was not stopped is named; a session that is not loaded has nothing to stop', withFamily({ statuses: ['p', 'c', 'g'], denied: ['c'] }, async (tree, host) => {
  host.gone = 'g'
  await tree.pick('p', 'stop-children')
  assert.match(tree.modal().textContent, /children\.stopLeft T-c \(denied\)/)
  assert.doesNotMatch(tree.modal().textContent, /T-g|T-p/)
}))

test("the shared menu of dsh has the entry too, under the same condition", async () => {
  const host = createHost({ family: FAMILY() })
  const menus = []
  const tree = await mountTree({
    sessions: Object.fromEntries(FAMILY().map((s) => [s.id, s])), statuses: new Map([['g', { running: true }]]),
    workspaces: { items: [{ workspaceId: 'W', title: 'W', path: '/fixture/W', sessionIds: ['p', 'x'] }] },
    services: (lists) => ({ ...host.services(lists), contextMenus: { register: (menu) => { menus.push(menu); return () => {} }, open: () => {} } }),
  })
  try {
    const entries = (sessionId) => menus.find((menu) => menu.target === 'session').resolve({ sessionId, displayTitle: 'T' })
    assert.ok(!entries('x').some(({ id }) => id === 'bw-stop-children'))
    const entry = entries('p').find(({ id }) => id === 'bw-stop-children')
    assert.equal(entry.label, 'children.stop')
    await tree.act(() => { entry.run() })
    assert.deepEqual(host.log, ['cancel g'])
  } finally { await tree.close() }
})
