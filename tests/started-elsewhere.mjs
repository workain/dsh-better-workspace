// harness-control#2934: a blank session that another page started (the core marks
// it `startedElsewhere`) is left alone, in the whole shipped plugin.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mountTree } from './tree-dom.mjs'

const PATH = '/fixture/W'
const blank = (id, more = {}) => ({ id, displayTitle: id, blank: true, updatedAt: 1, cwd: PATH, retainedBy: {}, ...more })
const theirs = (id) => blank(id, { startedElsewhere: true })
const byId = (list) => Object.fromEntries(list.map((s) => [s.id, s]))
const spaceOf = (list) => ({ items: [{ workspaceId: 'W', title: 'W', path: PATH, sessionIds: list.map((s) => s.id) }] })

const withTree = async (sessions, run, options = {}) => {
  const tree = await mountTree({ sessions: byId(sessions), workspaces: spaceOf(sessions), ...options })
  tree.publish = (list) => tree.act(() => {
    tree.lists.workspaces.set({ ...tree.lists.workspaces.getSnapshot(), ...spaceOf(list) })
    tree.lists.sessions.set({ ids: list.map((s) => s.id), byId: byId(list), phase: 'ready', projectionsBySession: {} })
  })
  tree.colored = () => Object.keys(tree.view().styling || {}).filter((key) => key.startsWith('session:')).sort()
  try { await run(tree) } finally { await tree.close() }
}

/** Opens the folder's preset dialog, picks `special`, confirms; returns what the Host was asked to do. */
const choosePreset = async (sessions) => {
  const asked = []
  await withTree(sessions, async (tree) => {
    const doc = tree.window.document
    tree.host.ctx.uiWorkspace.openWorkspace = async (id, _beforeOpen, options) => { asked.push(['openWorkspace', id, options.agentPreset]) }
    await tree.act(() => tree.host.mount('remote.agentPresets', {
      list: async () => ({ ok: true, value: { presets: [{ id: 'standard', isDefault: true }, { id: 'special' }] } }),
      select: async (id, preset) => { asked.push(['select', id, preset]); return { ok: true } },
    }))
    await tree.act(() => tree.actions.setPref('density', 'compact')) // render once more: the face is read per render
    globalThis.fetch = tree.window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, value: { overrides: { W: 'special' } } }) })
    await tree.fire(doc.querySelector('[data-row-key="ws-W"]'), 'contextmenu')
    await tree.selectMenu('ws-preset')
    const modal = () => doc.querySelector('[data-modal="wsPreset.title"]')
    assert.ok(modal(), 'the preset dialog opened')
    await tree.fire(modal().querySelector('.bw-select'), 'click')
    await tree.selectMenu('special')
    await tree.fire([...modal().querySelectorAll('button')].find((b) => b.textContent === 'confirm'), 'click')
    await tree.act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  })
  return asked
}

test('the folder preset goes to the own blank, not to one another page started', async () => {
  assert.deepEqual(await choosePreset([theirs('theirs'), blank('ours')]), [['select', 'ours', 'special']])
})

test('with only another page\'s blank the folder preset opens a session of its own', async () => {
  assert.deepEqual(await choosePreset([theirs('theirs')]), [['openWorkspace', 'W', 'special']])
})

test('without the mark (an older core) the first blank takes the folder preset, as before', async () => {
  assert.deepEqual(await choosePreset([blank('first'), blank('second')]), [['select', 'first', 'special']])
})

test('automatic colors skip a session another page started, and keep skipping it', () =>
  withTree([blank('old')], async (tree) => {
    await tree.act(() => tree.actions.setPref('autoStyle', true))
    await tree.publish([blank('old'), theirs('theirs'), blank('ours')])
    assert.deepEqual(tree.colored(), ['session:ours'])
    await tree.publish([blank('old'), { ...blank('theirs'), blank: false }, blank('ours')])
    assert.deepEqual(tree.colored(), ['session:ours'], 'its first turn does not color it either')
  }))

test('an own session that carries the mark until its create response still gets its color', () =>
  withTree([blank('old')], async (tree) => {
    await tree.act(() => tree.actions.setPref('autoStyle', true))
    await tree.publish([blank('old'), theirs('ours')])
    assert.deepEqual(tree.colored(), [])
    await tree.publish([blank('old'), blank('ours')])
    assert.deepEqual(tree.colored(), ['session:ours'])
  }))
