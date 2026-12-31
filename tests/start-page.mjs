import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// The chunk with the globals a browser gives it.
function feature() {
  let result
  vm.runInNewContext(readFileSync(new URL('../src/client.service.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: ({ factory }) => { result = factory(() => ({})) } } }, URL,
  })
  return result
}
const page = (org = '11') => new JSDOM(`<!DOCTYPE html><meta id="__hc_door_id" data-hc-ws="${org}"><button><span data-slot="sidebar.brand.name">W</span></button>`, { url: 'https://dsh.example/' }).window
const answer = body => async () => ({ ok: true, json: async () => body })
function corner(win, takes = true) {
  const clicks = []
  win.document.addEventListener('click', event => { clicks.push(event.target.textContent); if (takes) event.preventDefault() }, true)
  return clicks
}
const open = (win, request, id = 'w1') => feature().openStartPage(win.document, request, win.MouseEvent, id)

test('with a start page the click goes to the corner, and the page takes it', async () => {
  const win = page(), clicks = corner(win), asked = []
  assert.equal(await open(win, async (url, init) => { asked.push([url, init.headers['X-Workain-Expected-Workspace']]); return answer({ landing: {} })() }), true)
  assert.deepEqual(clicks, ['W'])
  assert.deepEqual(asked, [['https://dsh.example/_frontdoor/hc/api/org/landing', '11']])
})
test('without a start page nothing is clicked: dsh\'s corner would start a chat', async () => {
  for (const request of [answer({ landing: null }), async () => ({ ok: false }), async () => { throw Error('offline') }]) {
    const win = page(), clicks = corner(win)
    assert.equal(await open(win, request), false)
    assert.deepEqual(clicks, [])
  }
  const win = page('none'), clicks = corner(win)
  assert.equal(await open(win, answer({ landing: {} })), false)
  assert.deepEqual(clicks, [])
})
test('a click that nobody takes is not reported as opened', async () => {
  const win = page(); corner(win, false)
  assert.equal(await open(win, answer({ landing: {} })), false)
})
test('a start page that knows folders takes the workspace, and the corner is not clicked', async () => {
  const win = page(), clicks = corner(win), asked = []
  win.document.addEventListener('workain:start-page', event => { asked.push(event.detail.workspaceId); event.preventDefault() })
  assert.equal(await open(win, answer({ landing: {} }), 'w7'), true)
  assert.deepEqual(asked, ['w7'])
  assert.deepEqual(clicks, [])
})
