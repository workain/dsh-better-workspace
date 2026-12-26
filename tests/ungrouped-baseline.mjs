// harness-control#2749: the tree must not render sessions under "Ungrouped",
// apart from the workspaces (folders) that own them, merely because the
// workspace stream's first baseline has not arrived yet.
//
// The workspace list (`useWorkspaces`) and the session list (`useSessions`)
// are two independent Host streams. Before the workspace baseline, the store
// holds `items: []` with `phase: 'pending'`, and the Ungrouped bucket is
// "every visible session no workspace accounts for" -- so it used to be EVERY
// session, for as long as the session stream led. The invariant this checks:
// a session is never rendered outside its folder unless it truly has none.
//
// Same approach as session-groups.mjs: slice the shipped source and execute
// it. The slice is the Ungrouped computation itself (from `const accounted =`
// to the end of its `if` block), run against plain stubs for the render-scope
// values it reads, so the assertions describe what the shipped code COMPUTES.
// On the unfixed source this slice runs without error and returns every
// session -- a real red, not a missing-anchor crash.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'src/client.js'), 'utf8')

const START = '      const accounted = new Set()'
const END = '\n\n      // (v0.36.4) The drag-time chain EXPANSION is retired.'

const loadUngrouped = () => {
  const start = source.indexOf(START)
  const end = source.indexOf(END, start)
  assert.ok(start !== -1 && end > start, 'slice anchors for the Ungrouped computation')
  const body = source.slice(start, end) + '\n      return ungrouped'
  // Every free name the block reads, supplied as a parameter.
  return new Function(
    'items', 'list', 'phase', 'workspaceStreamState', 'currentId', 'archivedSet', 'archivedFilter',
    'sessionVisible', 'keptAsParent', 'sessionRowOf', 'pinnedPartitionInPlace', 'workspacesLate', 'normDiskPath',
    body,
  )
}

const run = ({ items, phase, state, late = false }) => {
  const list = {
    ids: ['s1', 's2', 's3'],
    byId: {
      s1: { id: 's1', updatedAt: 3 },
      s2: { id: 's2', updatedAt: 2 },
      s3: { id: 's3', updatedAt: 1 },
    },
    phase: 'ready',
  }
  const rows = loadUngrouped()(
    items, list, phase, state, null, new Set(), 'default',
    () => true, () => false, (id, { updatedAt }) => ({ id, updatedAt }), () => {}, late, String,
  )
  return rows.map((r) => r.id)
}

const WORKSPACES = [
  { workspaceId: 'w1', sessionIds: ['s1', 's2'] },
]

test('hc#2749: before the workspace baseline, no session is claimed Ungrouped', () => {
  // The bug: sessions have arrived, workspaces have not.
  assert.deepEqual(run({ items: [], phase: 'pending', state: 'loading' }), [],
    'every session was rendered under Ungrouped, apart from its folder, while the workspace list was still pending')
})

test('hc#2749: after the baseline, only sessions no workspace owns are Ungrouped', () => {
  // Control: the bucket is not deleted, only made conditional on knowing.
  assert.deepEqual(run({ items: WORKSPACES, phase: 'ready', state: 'idle' }), ['s3'])
})

test('hc#2749: a ready-but-reconnecting stream keeps its last list (no regression)', () => {
  // handleCarrierFailure keeps items and sets state 'loading' with phase still 'ready'.
  assert.deepEqual(run({ items: WORKSPACES, phase: 'ready', state: 'loading' }), ['s3'])
})

test('hc#2749: a stream that failed before any baseline still shows the sessions', () => {
  // 'error' before a baseline will never deliver one; hiding the sessions
  // forever would be worse than showing them ungrouped.
  assert.deepEqual(run({ items: [], phase: 'pending', state: 'error' }), ['s1', 's2', 's3'])
})

test('hc#2749: a list that is late does not hide the sessions for ever', () => {
  assert.deepEqual(run({ items: [], phase: 'pending', state: 'loading', late: true }), ['s1', 's2', 's3'])
})
