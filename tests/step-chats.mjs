// workain/mkk-assistant#16: the working chats of process steps (`hidden-…`) have no row, and "Ungrouped" does
// not draw hundreds of rows at once. The shipped plugin, whole, in jsdom.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountTree } from './tree-dom.mjs'

const chat = (id, title, updatedAt, more = {}) => ({ id, title, blank: false, updatedAt, ...more })
const byId = (rows) => Object.fromEntries(rows.map((row) => [row.id, row]))
const workspaceOf = (sessionIds) => ({
  items: [{ workspaceId: 'w1', title: 'Books', path: '/w/books', sessionIds, createdAt: 1 }],
})
const keys = (tree) => [...tree.window.document.querySelectorAll('[data-row-key^="session:"]')]
  .map((row) => row.getAttribute('data-row-key').slice('session:'.length))
const more = (tree) => tree.window.document.querySelector('.bw-overflow-row')

test('a step chat has no row, in a folder or without one; the run chat next to it has', async () => {
  const tree = await mountTree({
    sessions: byId([
      chat('a', 'Chat', 5), chat('hidden-wait-1', 'Шаг процесса', 4),
      chat('run-1', 'Процесс, 29.12.2026', 3), chat('hidden-wait-2', 'Шаг процесса', 2, { running: true }),
    ]),
    workspaces: { ...workspaceOf(['a', 'hidden-wait-1']), pinnedSessionIds: ['hidden-wait-1'] },
  })
  assert.deepEqual(keys(tree), ['a', 'run-1'])
  await tree.close()
})

test('an open step chat has no row either, nor in the archived view', async () => {
  const tree = await mountTree({
    sessions: byId([chat('a', 'Chat', 5), chat('hidden-wait-1', 'Шаг процесса', 4, { retainedBy: { mainView: 1 } })]),
    workspaces: { ...workspaceOf(['a', 'hidden-wait-1']), archivedSessionIds: ['hidden-wait-1'] },
  })
  assert.deepEqual(keys(tree), ['a'])
  await tree.act(() => tree.actions.setArchivedFilter('show'))
  assert.deepEqual(keys(tree), ['a'])
  await tree.close()
})

test('Ungrouped draws 50 rows, keeps the ones that need a person, and shows the rest on request', async () => {
  const runs = Array.from({ length: 120 }, (_, i) => chat('run-' + i, 'Процесс ' + i, 1000 - i))
  runs[110].running = true
  runs[115].retainedBy = { mainView: 1 }
  const steps = Array.from({ length: 300 }, (_, i) => chat('hidden-wait-' + i, 'Шаг процесса', 2000 + i))
  const tree = await mountTree({ sessions: byId([chat('a', 'Chat', 5), ...runs, ...steps]), workspaces: workspaceOf(['a']) })
  assert.deepEqual(keys(tree), ['a', ...runs.slice(0, 50).map((row) => row.id), 'run-110', 'run-115'])
  assert.equal(more(tree).textContent, 'sessions.expand 68')
  await tree.fire(more(tree), 'click')
  assert.equal(keys(tree).length, 1 + 100 + 2)
  await tree.fire(more(tree), 'click')
  assert.equal(keys(tree).length, 1 + 120)
  assert.equal(more(tree).textContent, 'sessions.collapse')
  await tree.fire(more(tree), 'click')
  assert.equal(keys(tree).length, 1 + 52)
  await tree.close()
})

test('a short Ungrouped list has no extra row', async () => {
  const tree = await mountTree({ sessions: byId([chat('a', 'Chat', 5), chat('b', 'Loose', 4)]), workspaces: workspaceOf(['a']) })
  assert.deepEqual(keys(tree), ['a', 'b'])
  assert.equal(more(tree), null)
  await tree.close()
})
