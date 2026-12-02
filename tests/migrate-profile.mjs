// Profile migration for the scoped rename (ROAST PR #5, B1): the saved
// `better-workspace` row must follow the package to its new name.
import test from 'node:test'
import assert from 'node:assert/strict'
import { migrateText, pluginRows } from '../scripts/migrate-profile.mjs'

// Exactly the shape dsh-config-editor writes after a settings change.
const DSH_WRITTEN = `- insert:
    - id: bw-tree-fixture
      name: bw-tree-fixture
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
- id: better-workspace
  name: dsh-better-workspace
  config:
    serviceSessions:
      ws-keep: sess-keep-me
    compactChains: false
`

test('dsh-written row: only its name changes, every other byte stays', () => {
  const r = migrateText(DSH_WRITTEN)
  assert.equal(r.status, 'migrated')
  assert.equal(r.text, DSH_WRITTEN.replace('  name: dsh-better-workspace\n', "  name: '@workain/dsh-better-workspace'\n"))
})

test('idempotent: a migrated file is left alone', () => {
  const once = migrateText(DSH_WRITTEN).text
  const twice = migrateText(once)
  assert.equal(twice.status, 'unchanged')
  assert.equal(twice.text, once)
})

test('manual mount form, quoted names, name before id, comments and !!js survive', () => {
  const text = `# my profile
- insert:
    - id: better-workspace
      name: 'dsh-better-workspace'   # mounted by hand
- name: "dsh-better-workspace"
  id: 'better-workspace'
  disabled: !!js 'false'
  config: { compactChains: true }
- id: other
  name: dsh-better-workspace
`
  const r = migrateText(text)
  assert.equal(r.status, 'migrated')
  assert.match(r.text, /- id: better-workspace\n      name: '@workain\/dsh-better-workspace'   # mounted by hand/)
  assert.match(r.text, /- name: '@workain\/dsh-better-workspace'\n  id: 'better-workspace'\n  disabled: !!js 'false'/)
  assert.match(r.text, /- id: other\n  name: dsh-better-workspace\n/, 'a row with another id is not ours')
  assert.match(r.text, /^# my profile\n/)
})

test('flow-style row', () => {
  const r = migrateText("- { id: better-workspace, name: dsh-better-workspace, config: { compactChains: false } }\n")
  assert.equal(r.text, "- { id: better-workspace, name: '@workain/dsh-better-workspace', config: { compactChains: false } }\n")
})

test('both rows present: refuse by default, or keep the chosen one', () => {
  const both = DSH_WRITTEN + `- id: better-workspace
  name: "@workain/dsh-better-workspace"
  config:
    serviceSessions:
      ws-new: sess-new
`
  const refused = migrateText(both)
  assert.equal(refused.status, 'refused')
  assert.equal(refused.text, both)
  const legacy = migrateText(both, { keep: 'legacy' })
  assert.equal(pluginRows(legacy.text.split('\n')).length, 1)
  assert.match(legacy.text, /name: '@workain\/dsh-better-workspace'\n  config:\n    serviceSessions:\n      ws-keep: sess-keep-me/)
  assert.doesNotMatch(legacy.text, /ws-new/)
  const current = migrateText(both, { keep: 'current' })
  assert.equal(pluginRows(current.text.split('\n')).length, 1)
  assert.match(current.text, /ws-new: sess-new/)
  assert.doesNotMatch(current.text, /ws-keep|name: dsh-better-workspace/)
  assert.match(current.text, /welcomeNoticeVersion/, 'unrelated rows stay')
})

test('CRLF files keep CRLF', () => {
  const r = migrateText(DSH_WRITTEN.replace(/\n/g, '\r\n'))
  assert.ok(r.text.includes("name: '@workain/dsh-better-workspace'\r\n  config:"))
  assert.ok(!/[^\r]\n/.test(r.text))
})
