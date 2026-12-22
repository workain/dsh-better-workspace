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

// ---- write side: what each UI action stores (ROAST #6 non-blocking 1) ----
// Apply ConfigForm path operations to a stored value, as the host does.
const applyOps = (value, ops) => {
  const next = plain(value)
  for (const { op, path, value: v } of plain(ops || [])) {
    let node = next
    for (const key of path.slice(0, -1)) node = node[key] = node[key] && typeof node[key] === 'object' ? node[key] : {}
    if (op === 'set') node[path[path.length - 1]] = v
    else if (op === 'unset') delete node[path[path.length - 1]]
    else throw new Error('unknown op ' + op)
  }
  return next
}
const STORED = () => ({
  serviceSessions: { w1: 's1' }, compactChains: false, styling: { x: 1 },
  groups: [
    { path: ['Inbox'], order: 0, hcGroupId: 1 },
    { path: ['Inbox', 'ROAST'], color: '#d03c3c', order: 1, hcGroupId: 7, extra: 'kept' },
    { path: ['Workain'], order: 2, hcGroupId: 2 },
  ],
  workspaceGroups: { a: ['Inbox', 'ROAST'], b: ['Workain'], c: ['Inbox'] },
  workspaceOrder: ['c', 'b', 'a'],
})
const SETTINGS_ID = /^wfg-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const write = (stored, builder) => applyOps(stored, builder(plain(stored)))

test('move a workspace: only its membership changes', () => {
  const before = STORED()
  const after = write(before, s => h.cfgSetWorkspaceGroupOps(s.groups, 'b', ['Inbox', 'ROAST']))
  eq(after, { ...before, workspaceGroups: { ...before.workspaceGroups, b: ['Inbox', 'ROAST'] } })
})

test('move to a new group: the declaration is appended, the others keep every field', () => {
  const before = STORED()
  const after = write(before, s => h.cfgSetWorkspaceGroupOps(s.groups, 'c', ['Workain', 'New']))
  const { settingsId, ...created } = after.groups.at(-1)
  assert.match(settingsId, SETTINGS_ID, 'a new group gets a durable settings identity')
  eq([...after.groups.slice(0, -1), created], [...before.groups, { path: ['Workain', 'New'] }])
  eq(after.workspaceGroups, { ...before.workspaceGroups, c: ['Workain', 'New'] })
})

test('move to the top level unsets exactly one membership', () => {
  const before = STORED()
  const after = write(before, s => h.cfgSetWorkspaceGroupOps(s.groups, 'a', []))
  eq(after.workspaceGroups, { b: ['Workain'], c: ['Inbox'] })
  eq(after.groups, before.groups)
})

test('rename a group: prefix rewrite keeps color, order, hcGroupId and unknown keys', () => {
  const before = STORED()
  const after = write(before, s => h.cfgMoveGroupOps(s.groups, s.workspaceGroups, ['Inbox'], ['Inbox-HC']))
  eq(after.groups, [
    { path: ['Inbox-HC'], order: 0, hcGroupId: 1 },
    { path: ['Inbox-HC', 'ROAST'], color: '#d03c3c', order: 1, hcGroupId: 7, extra: 'kept' },
    { path: ['Workain'], order: 2, hcGroupId: 2 },
  ])
  eq(after.workspaceGroups, { a: ['Inbox-HC', 'ROAST'], b: ['Workain'], c: ['Inbox-HC'] })
  for (const key of ['serviceSessions', 'compactChains', 'styling', 'workspaceOrder']) eq(after[key], before[key], key + ' untouched')
})

test('move a group under another: members follow, nothing else moves', () => {
  const before = STORED()
  const after = write(before, s => h.cfgMoveGroupOps(s.groups, s.workspaceGroups, ['Inbox', 'ROAST'], ['Workain', 'ROAST']))
  eq(after.groups.map(g => g.path), [['Inbox'], ['Workain', 'ROAST'], ['Workain']])
  eq(after.groups[1], { path: ['Workain', 'ROAST'], color: '#d03c3c', order: 1, hcGroupId: 7, extra: 'kept' })
  eq(after.workspaceGroups, { a: ['Workain', 'ROAST'], b: ['Workain'], c: ['Inbox'] })
  assert.equal(h.cfgMoveGroupOps(before.groups, before.workspaceGroups, ['Inbox'], ['Inbox']), null, 'a no-op writes nothing')
})

test('add and delete a group touch only the groups array', () => {
  const before = STORED()
  const added = write(before, s => h.cfgAddGroupOps(s.groups, ['Empty']))
  const { settingsId, ...created } = added.groups.at(-1)
  assert.match(settingsId, SETTINGS_ID, 'a new group gets a durable settings identity')
  eq({ ...added, groups: [...added.groups.slice(0, -1), created] }, { ...before, groups: [...before.groups, { path: ['Empty'] }] })
  assert.equal(h.cfgAddGroupOps(before.groups, ['Inbox']), null, 'an existing declaration is not duplicated')
  const removed = write(added, s => h.cfgRemoveGroupOps(s.groups, ['Empty']))
  eq(removed, before)
})

test('three successive writes all survive', () => {
  let stored = STORED()
  stored = write(stored, s => h.cfgSetWorkspaceGroupOps(s.groups, 'b', ['Inbox']))
  stored = write(stored, s => h.cfgMoveGroupOps(s.groups, s.workspaceGroups, ['Workain'], ['Workain-HC']))
  stored = write(stored, s => h.cfgAddGroupOps(s.groups, ['Later']))
  eq(stored.workspaceGroups, { a: ['Inbox', 'ROAST'], b: ['Inbox'], c: ['Inbox'] })
  eq(stored.groups.map(g => [g.path, g.hcGroupId]), [[['Inbox'], 1], [['Inbox', 'ROAST'], 7], [['Workain-HC'], 2], [['Later'], undefined]].map(([p, id]) => [p, id]).map(x => plain(x)))
  eq(stored.serviceSessions, { w1: 's1' })
})
