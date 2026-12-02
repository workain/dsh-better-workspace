// Workspace groups from settings: the profile Config contract the
// harness-control importer writes (groups / workspaceGroups / workspaceOrder).
import test from 'node:test'
import assert from 'node:assert/strict'
import { entryHelpers, chunk } from './chunks.mjs'

const h = entryHelpers({})
// Values come from the client's own VM realm: compare them structurally.
const plain = x => JSON.parse(JSON.stringify(x))
const eq = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message)
const ws = (workspaceId, title, path = '/w/' + workspaceId) => ({ workspaceId, title, path, sessionIds: [] })
const names = node => node.seq.map(item => item.kind === 'folder' ? 'F:' + item.node.name : 'W:' + item.entry.workspaceId)

const CONFIG = {
  groups: [
    { path: ['Inbox'], order: 0, hcGroupId: 1 },
    { path: ['Inbox', 'ROAST'], color: '#cc3333', order: 1, hcGroupId: 7 },
    { path: ['Workain'], order: 2 },
    { path: ['Workain', 'ROAST'], color: '#cc3333', order: 3, hcGroupId: 7 },
    { path: ['Workain', 'Empty'], order: 4 },
  ],
  workspaceGroups: { a: ['Inbox', 'ROAST'], b: ['Workain', 'ROAST'], c: ['Workain'], d: ['Inbox'] },
  workspaceOrder: ['c', 'b', 'a', 'd'],
}

test('normalize: literal segments, order, inactive when empty', () => {
  const g = h.normalizeWorkspaceGroups({
    groups: [{ path: ['B'], order: 5 }, { path: ['A'] }, { path: [] }, { path: ['x/y', ' z '] }],
    workspaceGroups: { w1: ['a/b'], w2: [] },
    workspaceOrder: ['w2', 3, 'w1'],
  })
  eq(g.groups.map(x => x.key), ['A', 'x／y/z', 'B'], 'order overrides index; "/" inside a segment never splits')
  eq(g.members, { w1: ['a／b'] }, 'empty memberships are dropped')
  eq(g.order, ['w2', 'w1'])
  assert.equal(g.active, true)
  assert.equal(h.normalizeWorkspaceGroups(undefined).active, false)
  assert.equal(h.normalizeWorkspaceGroups({ groups: [], workspaceGroups: {}, workspaceOrder: ['a'] }).active, false)
})

test('buildTree: settings groups (with the HC project level) replace "/" titles', () => {
  const items = [ws('a', 'ROAST/one'), ws('b', 'Reviews'), ws('c', 'Main'), ws('d', 'Mail'), ws('e', 'Loose/Title')]
  const tree = h.buildTree(items, 'disk', {}, {}, h.normalizeWorkspaceGroups(CONFIG))
  eq(names(tree), ['F:Inbox', 'F:Workain', 'W:e'], 'declared groups first in Config order, then unlisted workspaces')
  const loose = tree.workspaces.find(w => w.workspaceId === 'e')
  assert.equal(loose.leaf, 'Loose/Title', 'a title is never split while settings groups are active')
  const inbox = tree.folders.find(f => f.name === 'Inbox')
  const workain = tree.folders.find(f => f.name === 'Workain')
  eq(names(inbox), ['F:ROAST', 'W:d'])
  eq(names(workain), ['F:ROAST', 'F:Empty', 'W:c'], 'an empty declared group still renders')
  const roast = workain.folders.find(f => f.name === 'ROAST')
  assert.equal(roast.color, '#cc3333')
  eq(roast.workspaces.map(w => [w.workspaceId, w.leaf, w.folderPath]), [['b', 'Reviews', 'Workain/ROAST']])
  assert.equal(inbox.folders[0].workspaces[0].leaf, 'ROAST/one', '"/" in a member title stays text')
})

test('buildTree: workspaceOrder orders members; local drag order still wins', () => {
  const items = [ws('x', 'X'), ws('y', 'Y'), ws('z', 'Z')]
  const cfg = h.normalizeWorkspaceGroups({ groups: [{ path: ['G'] }], workspaceGroups: { x: ['G'], y: ['G'], z: ['G'] }, workspaceOrder: ['z', 'x', 'y'] })
  const g = h.buildTree(items, 'disk', {}, {}, cfg).folders[0]
  eq(names(g), ['W:z', 'W:x', 'W:y'])
  const dragged = h.buildTree(items, 'disk', {}, { G: ['w:y'] }, cfg).folders[0]
  eq(names(dragged), ['W:y', 'W:z', 'W:x'])
})

test('buildTree: without settings groups nothing changes', () => {
  const items = [ws('a', 'g/A'), ws('b', 'B')]
  for (const mode of ['disk', 'disk-slash', 'slash']) {
    eq(h.buildTree(items, mode, {}, {}, h.normalizeWorkspaceGroups({})), h.buildTree(items, mode, {}, {}),
      mode + ': an empty Config is the old tree')
  }
  eq(names(h.buildTree(items, 'disk', {}, {}, undefined)), ['W:a', 'W:b'])
})

test('compressTree keeps a settings group colour through chain compression', () => {
  const cfg = h.normalizeWorkspaceGroups({ groups: [{ path: ['P', 'Q'], color: 'teal' }, { path: ['P', 'R'] }], workspaceGroups: { a: ['P', 'Q'], b: ['P', 'Q'], c: ['P', 'R'] } })
  const tree = h.buildTree([ws('a', 'A'), ws('b', 'B'), ws('c', 'C')], 'disk', {}, {}, cfg)
  const p = h.materializeChain(h.compressTree(tree.folders[0]))
  assert.equal(p.folders.find(f => f.name === 'Q').color, 'teal')
})

test('binding store: generic Config mutation is revision-guarded', async () => {
  const service = chunk('service', { react: { createElement: () => null }, '@deepseek-ai/dsh-client-ui-primitives': {} })
  const store = service.createBindingStore()
  await assert.rejects(store.mutate([{ op: 'set', path: ['groups'], value: [] }]), /settings-unavailable/)
  const calls = []
  let accepted = true
  const form = { getSnapshot: () => ({ status: 'ready', writable: true, revision: 'r7', value: {} }), subscribe: () => () => {},
    mutate: async (ops, revision) => { calls.push([ops, revision]); return accepted } }
  store.attach(form)
  const ops = [{ op: 'set', path: ['workspaceGroups', 'w1'], value: ['Inbox'] }]
  await store.mutate(ops)
  eq(calls, [[ops, 'r7']])
  accepted = false
  await assert.rejects(store.mutate(ops), /settings-refused/)
})
