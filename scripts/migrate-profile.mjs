#!/usr/bin/env node
/**
 * Migrate a dsh profile from the unscoped `dsh-better-workspace` package to
 * `@workain/dsh-better-workspace`, keeping the plugin's saved settings.
 *
 * dsh persists a settings write as a profile `cordis.patch.yml` row
 * `{ id: better-workspace, name: <package>, config }`. The row is matched by
 * `name`, so after `dsh plugin remove dsh-better-workspace` +
 * `dsh plugin add @workain/dsh-better-workspace` the old row no longer applies:
 * the settings read back empty, and the first UI write appends a second row
 * (ROAST PR #5, B1). This script rewrites that row's `name` in place.
 *
 * Run it while the profile's Host is STOPPED (dsh rewrites the file from its
 * in-memory copy on the next settings write):
 *
 *   node <profile>/node_modules/@workain/dsh-better-workspace/scripts/migrate-profile.mjs <profileDir>
 *   # <profileDir> defaults to $DSH_HOME/profiles/<--profile, default web>
 *
 * Line-based on purpose: the file may carry comments and `!!js` tags that a
 * YAML round-trip would destroy. Only the `name:` value of rows whose `id` is
 * `better-workspace` is touched; everything else is byte-identical. A backup
 * `cordis.patch.yml.bak-<timestamp>` is written next to it.
 *
 * Exit codes: 0 migrated or nothing to do; 2 refused (see message); 1 error.
 *
 * If a row under the NEW name already exists (a settings write already happened
 * after the package swap), both rows would claim the same entry. The script
 * refuses unless told which one wins:
 *   --keep=legacy   rename the old row and drop the new one (restore old settings)
 *   --keep=current  drop the old row (keep what was written after the swap)
 */
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const ROW_ID = 'better-workspace'
export const LEGACY_NAME = 'dsh-better-workspace'
export const CURRENT_NAME = '@workain/dsh-better-workspace'

const unquote = (value) => {
  const v = value.trim()
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) return v.slice(1, -1)
  return v
}
const indentOf = (line) => line.length - line.trimStart().length

/**
 * Block-style sequence items: `- key: value` at column d, further keys of the
 * same mapping at column d + 2. Returns { start, end, keys: {key: lineIndex} }.
 * A flow mapping on one line (`- { id: ..., name: ... }`) is returned with
 * `flow: true`.
 */
export function findRows(lines) {
  const rows = []
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(\s*)- (.*)$/.exec(lines[i])
    if (!m) continue
    const dash = m[1].length
    const first = m[2]
    if (first.trimStart().startsWith('{')) {
      rows.push({ start: i, end: i + 1, flow: true })
      continue
    }
    const keyCol = dash + 2
    const keys = {}
    const keyOf = (text) => {
      const k = /^([A-Za-z_][\w-]*):(?:\s|$)/.exec(text)
      return k ? k[1] : null
    }
    const k0 = keyOf(first)
    if (!k0) continue // a scalar or a nested sequence item: not a mapping row
    keys[k0] = i
    let end = i + 1
    for (; end < lines.length; end += 1) {
      const line = lines[end]
      if (line.trim() === '' || line.trimStart().startsWith('#')) continue
      const ind = indentOf(line)
      if (ind < keyCol) break
      if (ind === keyCol) {
        const k = keyOf(line.slice(keyCol))
        if (k && keys[k] === undefined) keys[k] = end
      }
    }
    // Trailing blank/comment lines belong to whatever follows.
    while (end > i + 1 && (lines[end - 1].trim() === '' || lines[end - 1].trimStart().startsWith('#'))) end -= 1
    rows.push({ start: i, end, keys })
  }
  return rows
}

const valueAt = (lines, index, key) => {
  const line = lines[index]
  const at = line.indexOf(key + ':')
  return unquote(line.slice(at + key.length + 1).replace(/\s+#.*$/, ''))
}
const flowValue = (line, key) => {
  const m = new RegExp('[{,]\\s*' + key + "\\s*:\\s*('[^']*'|\"[^\"]*\"|[^,}]+)").exec(line)
  return m ? unquote(m[1]) : undefined
}

/** Classify every row that belongs to this plugin. */
export function pluginRows(lines) {
  const out = []
  for (const row of findRows(lines)) {
    if (row.flow) {
      const line = lines[row.start]
      if (flowValue(line, 'id') !== ROW_ID) continue
      out.push({ ...row, name: flowValue(line, 'name') })
      continue
    }
    if (row.keys.id === undefined || valueAt(lines, row.keys.id, 'id') !== ROW_ID) continue
    out.push({ ...row, name: row.keys.name === undefined ? undefined : valueAt(lines, row.keys.name, 'name') })
  }
  return out
}

/**
 * Pure migration of the file text.
 * @returns {{ status: 'unchanged'|'migrated'|'refused', text: string, message: string }}
 */
export function migrateText(text, { keep } = {}) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const rows = pluginRows(lines)
  const legacy = rows.filter((row) => row.name === LEGACY_NAME)
  const current = rows.filter((row) => row.name === CURRENT_NAME)
  if (legacy.length === 0) return { status: 'unchanged', text, message: 'no row named ' + LEGACY_NAME + '; nothing to migrate' }
  if (current.length > 0 && keep !== 'legacy' && keep !== 'current') {
    return { status: 'refused', text, message: 'both a ' + LEGACY_NAME + ' row and a ' + CURRENT_NAME
      + ' row exist (settings were written after the package swap). Re-run with --keep=legacy to restore the old settings'
      + ' or --keep=current to keep the newer ones; the other row is removed.' }
  }
  const drop = new Set()
  if (current.length > 0 && keep === 'current') for (const row of legacy) drop.add(row)
  if (current.length > 0 && keep === 'legacy') for (const row of current) drop.add(row)
  for (const row of legacy) {
    if (drop.has(row)) continue
    if (row.flow) {
      lines[row.start] = lines[row.start].replace(/(name\s*:\s*)('dsh-better-workspace'|"dsh-better-workspace"|dsh-better-workspace)(?=\s*[,}])/, "$1'" + CURRENT_NAME + "'")
    } else {
      const i = row.keys.name
      lines[i] = lines[i].replace(/(name:\s*)('dsh-better-workspace'|"dsh-better-workspace"|dsh-better-workspace)/, "$1'" + CURRENT_NAME + "'")
    }
  }
  // Remove dropped rows bottom-up so earlier indices stay valid.
  for (const row of [...drop].sort((a, b) => b.start - a.start)) lines.splice(row.start, row.end - row.start)
  const renamed = legacy.filter((row) => !drop.has(row)).length
  return { status: 'migrated', text: lines.join(eol),
    message: 'renamed ' + renamed + ' row(s) to ' + CURRENT_NAME + (drop.size ? '; removed ' + drop.size + ' superseded row(s)' : '') }
}

function main(argv) {
  const args = argv.filter((a) => !a.startsWith('--'))
  const flag = (name) => { const hit = argv.find((a) => a.startsWith('--' + name + '=')); return hit ? hit.slice(name.length + 3) : undefined }
  const profile = flag('profile') || 'web'
  const dir = args[0] ? resolve(args[0]) : (process.env.DSH_HOME ? join(process.env.DSH_HOME, 'profiles', profile) : null)
  if (!dir) { console.error('usage: migrate-profile.mjs <profileDir> | DSH_HOME=... migrate-profile.mjs [--profile=web] [--keep=legacy|current]'); return 1 }
  const file = join(dir, 'cordis.patch.yml')
  if (!existsSync(file)) { console.log(file + ': not found; nothing to migrate'); return 0 }
  const before = readFileSync(file, 'utf8')
  const result = migrateText(before, { keep: flag('keep') })
  console.log(file + ': ' + result.message)
  if (result.status === 'refused') return 2
  if (result.status === 'unchanged') return 0
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  writeFileSync(file + '.bak-' + stamp, before)
  writeFileSync(file + '.tmp', result.text)
  renameSync(file + '.tmp', file)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = main(process.argv.slice(2))
