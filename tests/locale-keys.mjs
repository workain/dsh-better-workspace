/**
 * hc#2238: merging upstream v0.44.0 put a second 'batch.title' into every
 * dictionary. Upstream uses it for the multi-select bar ("Selected
 * sessions"); ours used it for the group-plan dialog ("Review group
 * changes"). In an object literal the later key silently wins, so the plan
 * dialog lost its title and the browser e2e could not find it. No dictionary
 * may hold a key twice, and the plan dialog owns its own key.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')
const keyLines = (segment) => [...segment.matchAll(/^ +'([^']+)': (?!\{)/gm)].map((m) => m[1])

const dictionaries = () => {
  const text = read('src/client.locales.js')
  const out = [
    ['zh', text.slice(text.indexOf('const zh = {'), text.indexOf('const en = {'))],
    ['en', text.slice(text.indexOf('const en = {'), text.indexOf('const LOCALES = {'))],
  ]
  const localesSegment = text.slice(text.indexOf('const LOCALES = {'))
  for (const block of localesSegment.split(/\/\* locale: /).slice(1)) {
    out.push([block.slice(0, block.indexOf(' ')).trim(), block.slice(block.indexOf('{'))])
  }
  return out
}

test('no dictionary declares a key twice (a later duplicate silently wins)', () => {
  const all = dictionaries()
  assert.equal(all.length, 21, 'zh, en and 19 shipped locales')
  for (const [tag, body] of all) {
    const seen = new Set()
    const dups = keyLines(body).filter((k) => (seen.has(k) ? true : (seen.add(k), false)))
    assert.deepEqual(dups, [], 'dictionary ' + tag + ' has no duplicate keys')
  }
})

test('the group-plan dialog and the multi-select bar use different keys', () => {
  const [[, zh], [, en]] = dictionaries()
  assert.match(en, /'batch\.plan\.title': "Review group changes"/)
  assert.match(en, /'batch\.title': 'Selected sessions'/)
  assert.ok(keyLines(zh).includes('batch.plan.title'))
  for (const [tag, body] of dictionaries()) assert.ok(keyLines(body).includes('batch.plan.title'), tag + ' has batch.plan.title')
  assert.match(read('src/client.batch-ui.js'), /title: t\('batch\.plan\.title'\)/)
})
