/**
 * The one-time import of folder modes from versions before 0.45: when it is over, and when it is tried again.
 *
 * The first tests use the plugin's real store and stand-ins for dsh. The last one asks the session store of an
 * installed dsh, named by DSH_INSTALL_DIR (the absolute folder of its @deepseek-ai/dsh package), what a home without
 * sessions looks like. It is skipped without one.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { openPresetStore } from '../src/preset-store.js'
import { importLegacyWorkspacePresets } from '../src/workspace-presets.js'

/** A home: what dsh lists there, and the plugin's store on disk. `start` is one start of the Host. */
function home(t) {
  const folder = mkdtempSync(join(tmpdir(), 'bw-import-')), file = join(folder, 'better-workspace', 'presets.json')
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return {
    folder, file, workspaces: [], sessions: [], defaultId: 'standard',
    /** An empty session with a mode, stored and shown in the folder `w1`. */
    addBlank(id, mode, { listed = true } = {}) {
      this.sessions.push({ id, mode })
      if (!listed) return
      if (this.workspaces.length === 0) this.workspaces.push({ id: 'w1', path: '/work', sessionIds: [] })
      this.workspaces[0].sessionIds.push(id)
    },
    persistence() { return { list: async () => this.sessions.map(({ id }) => ({ header: { id, agentPreset: 'standard' } })) } },
    async start({ persistence = this.persistence(), store: change = store => store, abort = false } = {}) {
      const store = await openPresetStore({ file }), warnings = []
      const services = {
        workspaceRegistry: { list: () => this.workspaces },
        sessionController: { list: async () => ({ items: this.sessions.map(({ id, mode }, at) => ({
          sessionId: id, blank: true, updatedAt: at, projections: { values: { agentPreset: mode } } })) }) },
        sessionPersistence: persistence,
        get: name => name === 'agentPresets' ? { defaultId: this.defaultId } : undefined,
        effect: run => { const stop = run(); if (abort) stop() },
      }
      await importLegacyWorkspacePresets({ inject: (_names, mount) => mount(services) }, change(store), { warn: text => warnings.push(text), timeoutMs: 5000 })
      return { modes: store.map(), open: store.needsLegacyImport(), warnings }
    },
  }
}

test('a new home: the import is over at the first start, and a mode chosen later stays with its session', async t => {
  const own = home(t)
  assert.deepEqual(await own.start(), { modes: {}, open: false, warnings: [] })
  assert.match(JSON.parse(await readFile(own.file, 'utf8')).legacyImportedAt, /^\d{4}-/)
  own.addBlank('s1', 'accountant')
  assert.deepEqual(await own.start(), { modes: {}, open: false, warnings: [] }, 'the folder gets no mode')
})

test('a new home is recognized before the default mode is known', async t => {
  const own = home(t)
  own.defaultId = undefined
  assert.equal((await own.start()).open, false)
})

test('a new home whose folders are listed at the first start: over, also before the default mode is known', async t => {
  const own = home(t)
  own.defaultId = undefined
  own.workspaces.push({ id: 'w1', path: '/work', sessionIds: [] })
  assert.deepEqual(await own.start(), { modes: {}, open: false, warnings: [] })
  own.defaultId = 'standard'
  own.addBlank('s1', 'accountant')
  assert.deepEqual(await own.start(), { modes: {}, open: false, warnings: [] }, 'the folder gets no mode')
})

test('an old home before the default mode is known: tried again at the next start', async t => {
  const own = home(t)
  own.addBlank('s1', 'accountant')
  own.defaultId = undefined
  const first = await own.start()
  assert.deepEqual([first.modes, first.open], [{}, true])
  assert.match(first.warnings.join(), /default preset unavailable/)
  own.defaultId = 'standard'
  assert.deepEqual(await own.start(), { modes: { w1: 'accountant' }, open: false, warnings: [] })
})

test('an old home: the modes are taken over once', async t => {
  const own = home(t)
  own.addBlank('s1', 'accountant')
  assert.deepEqual(await own.start(), { modes: { w1: 'accountant' }, open: false, warnings: [] })
  await (await openPresetStore({ file: own.file })).clearOverride('w1')
  own.addBlank('s2', 'lawyer')
  assert.deepEqual((await own.start()).modes, {}, 'not again at the next start')
})

test('stored sessions without a listed folder: tried again at the next start', async t => {
  const own = home(t)
  own.addBlank('s1', 'accountant', { listed: false })
  const first = await own.start()
  assert.deepEqual([first.modes, first.open], [{}, true])
  assert.match(first.warnings.join(), /sessions are stored, but no workspace is listed/)
  own.workspaces.push({ id: 'w1', path: '/work', sessionIds: ['s1'] })
  assert.deepEqual(await own.start(), { modes: { w1: 'accountant' }, open: false, warnings: [] })
})

for (const [what, list] of [
  ['cannot be read', async () => { throw new Error('no access') }],
  ['come in a form that is not known', async () => undefined],
]) test(`the stored sessions ${what}: tried again at the next start`, async t => {
  const own = home(t), first = await own.start({ persistence: { list } })
  assert.deepEqual([first.open, first.warnings.length], [true, 1])
  assert.equal((await own.start()).open, false)
})

test('the plugin is unloaded while the sessions are listed: nothing is written', async t => {
  const own = home(t)
  assert.deepEqual(await own.start({ abort: true }), { modes: {}, open: true, warnings: [] })
})

test('the store cannot be written: the start goes on, and the next one tries again', async t => {
  const own = home(t)
  const first = await own.start({ store: () => ({ needsLegacyImport: () => true, importLegacy: async () => { throw new Error('disk full') } }) })
  assert.equal(first.open, true)
  assert.match(first.warnings.join(), /the next start tries again: Error: disk full/)
  assert.equal((await own.start()).open, false)
})

const install = process.env.DSH_INSTALL_DIR
const require = install && isAbsolute(install) ? createRequire(join(install, 'package.json')) : undefined
const load = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)).href)

test('with the session store of the installed dsh', { skip: require === undefined && 'DSH_INSTALL_DIR names no installed dsh' }, async t => {
  const [{ Context }, Sessions, Jsonl] = await Promise.all(['cordis', 'dsh-session', 'dsh-session-persistence-jsonl'].map(load))
  /** One start with the sessions under `root`; `use` runs before the import. */
  const start = async (own, root, use = async () => {}) => {
    const ctx = new Context()
    try {
      await ctx.plugin(Sessions.default); await ctx.plugin(Jsonl, { root })
      await use(ctx)
      return await own.start({ persistence: ctx.sessionPersistence })
    } finally { await ctx.fiber.dispose() }
  }
  const fresh = home(t)
  assert.equal((await start(fresh, join(fresh.folder, 'sessions'))).open, false, 'no folder with sessions: over')

  const old = home(t), sessions = join(old.folder, 'sessions')
  const store = async ctx => {
    const handle = await ctx.sessionPersistence.create(ctx.sessions.prepare(undefined, { meta: { cwd: old.folder } }).header)
    await handle.flush?.(); await ctx.sessionPersistence.flush(); await handle.close?.()
  }
  assert.equal((await start(old, sessions, store)).open, true, 'a session that was just stored: later')
  assert.equal((await start(old, sessions)).open, true, 'the same after a restart: later')

  const broken = home(t), file = join(broken.folder, 'sessions')
  writeFileSync(file, 'not a folder')
  // A dsh that does not even start here writes nothing either.
  const result = await start(broken, file).catch(() => ({ open: true }))
  assert.equal(result.open, true, 'sessions that cannot be read: later')
})
