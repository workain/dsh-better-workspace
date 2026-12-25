/**
 * Session creation keeps the caller when this plugin fills in the preset of the workspace.
 *
 * The first tests need nothing. The others run on an installed dsh, named by DSH_INSTALL_DIR (the absolute folder of
 * its @deepseek-ai/dsh package), and are skipped without one. Real parts there: the gateway's dispatch and access
 * decision, tenancy, the organization plugin, the session controller, the session store and the projections.
 * Stand-ins: the Agent factory, the preset roster, the workspace registry and the stored logs.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { installWorkspacePresetInheritance } from '../src/workspace-presets.js'

const gone = () => Object.assign(new Error('unknown preset'), { code: 'agent-preset/not-found' })

/** The replaced `create` over a plain service that records its receiver. `failing` presets throw. */
function plain({ overrides = { w1: 'chosen' }, failing = [], resolveByPath = async () => undefined } = {}) {
  const calls = []
  const sessionController = {
    async create(request) {
      calls.push([this, request?.agentPreset, request?.agentPresetIsDefault])
      if (failing.includes(request?.agentPreset)) throw gone()
      return { sessionId: 's' }
    },
  }
  installWorkspacePresetInheritance({ inject: (_names, mount) => mount({
    workspaceRegistry: { list: () => [{ id: 'w1', path: '/repo' }], resolveByPath }, sessionController, effect: run => run(),
  }) }, { getOverrides: () => overrides })
  return { calls, sessionController }
}

for (const [branch, options, request, presets] of [
  ['a request that names a preset', {}, { workspaceId: 'w1', agentPreset: 'own' }, ['own']],
  ['a request without a workspace', {}, {}, [undefined]],
  ['a workspace without a preset', { overrides: {} }, { workspaceId: 'w1' }, [undefined]],
  ['the preset of the workspace', {}, { workspaceId: 'w1' }, ['chosen']],
  ['the second try after a preset that is gone', { failing: ['chosen'] }, { workspaceId: 'w1' }, ['chosen', undefined]],
  ['no request at all', {}, null, [undefined]],
]) test(`the original gets the receiver of the call: ${branch}`, async () => {
  const { calls, sessionController } = plain(options), receiver = { caller: 'somebody' }
  await sessionController.create.call(receiver, request)
  assert.deepEqual(calls.map(([, preset]) => preset), presets)
  assert.ok(calls.every(([self]) => self === receiver), 'each call has the receiver')
})

test('only a preset that the plugin fills in is marked as a default', async () => {
  for (const [options, request, marks] of [
    [{}, { workspaceId: 'w1' }, [['chosen', true]]],
    [{ failing: ['chosen'] }, { workspaceId: 'w1' }, [['chosen', true], [undefined, undefined]]],
    [{}, { workspaceId: 'w1', agentPreset: 'own' }, [['own', undefined]]],
    [{ overrides: {} }, { workspaceId: 'w1' }, [[undefined, undefined]]],
  ]) {
    const { calls, sessionController } = plain(options)
    await sessionController.create(request)
    assert.deepEqual(calls.map(([, preset, mark]) => [preset, mark]), marks)
  }
})

test('the last try, after the default preset failed too, gets the receiver as well', async () => {
  const { calls, sessionController } = plain({ failing: ['chosen', undefined] }), receiver = {}
  await assert.rejects(sessionController.create.call(receiver, { workspaceId: 'w1' }), { code: 'agent-preset/not-found' })
  assert.deepEqual(calls.map(([self, preset]) => [self === receiver, preset]), [[true, 'chosen'], [true, undefined], [true, undefined]])
})

test('without a receiver the original gets none either', async () => {
  const { calls, sessionController } = plain(), { create } = sessionController
  await create({ workspaceId: 'w1' })
  assert.deepEqual(calls.map(([self]) => self), [undefined])
})

const install = process.env.DSH_INSTALL_DIR
const require = install && isAbsolute(install) ? createRequire(join(install, 'package.json')) : undefined
const load = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)).href)
const skip = require === undefined && 'DSH_INSTALL_DIR names no installed dsh'

const ORG = '7', STARTED_BY = 'plugin:workain-org-scope/started-by'
const ANNA = { kind: 'tenant', tenantId: ORG, subjectId: 'person-a', roles: ['tenant-admin'] }
const BORIS = { kind: 'tenant', tenantId: ORG, subjectId: 'person-b', roles: ['tenant-member'] }
const PRESETS = ['standard', 'accountant', 'lawyer']

/** A Host of an organization with one workspace, this plugin's preset for it, and calls that come through the gateway. */
async function host(t, preset, { listPrepared, removed = [] } = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'bw-caller-')))
  const [{ Context, Service }, Agents, Presets, Gateway, Access, Tenancy, Sessions, Projections, Cache, Storage, StorageDomain,
    StorageJson, Query, Protocol, Typert, Controller, OrgScope] = await Promise.all(['cordis', 'dsh-agent', 'dsh-agent-preset-registry',
    'dsh-api-gateway', 'dsh-api-remote-access', 'dsh-experimental-tenancy', 'dsh-session', 'dsh-session-projection',
    'dsh-session-projection-cache', 'dsh-storage', 'dsh-storage-domain', 'dsh-storage-json', 'dsh-session-query',
    'dsh-typert-protocol', 'dsh-typert-registry', 'dsh-api-session-controller', 'dsh-workain-org-scope'].map(load))
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose(); rmSync(folder, { recursive: true, force: true }) })
  ctx.logger.warn = () => {}
  await ctx.plugin(Typert.default); await ctx.plugin(Sessions.default); await ctx.plugin(Projections.default)
  await ctx.plugin(Agents.default); await ctx.plugin(Storage.default); await ctx.plugin(StorageJson, { root: join(folder, 'storage') })
  await ctx.plugin(StorageDomain, { prefix: '', backend: 'json' }); await ctx.plugin(Cache.default, { writeEveryEvents: 1, writeIntervalMs: 10 })
  const modes = await ctx.sessionProjections.register(Presets.agentPresetProjectionDefinition)
  const known = (id = 'standard') => {
    if (!PRESETS.includes(id) || removed.includes(id)) throw new Protocol.RemoteError('agent-preset/not-found', `Unknown agent preset: ${id}`, { agentPreset: id, available: PRESETS })
    return id
  }
  ctx.provide('agentPresets', {
    presetForSession: session => modes.stateOf(session), resolve: async id => ({ id: known(id) }), mount: async (_ctx, id) => ({ id: known(id) }),
    select: async (agent, agentPreset) => { agent.session.append('agent-preset/selected', { agentPreset: known(agentPreset) }); return agentPreset },
  })
  ctx.provide('sessionPersistence', { list: async () => [], stat: async () => undefined, open: async () => { throw new Error('nothing is stored') } })
  ctx.agents.setFactory({ resume: () => { throw new Error('nothing sleeps') }, createAgent: async (_owner, { sessionId, meta, setup }) => {
    const session = ctx.sessions.prepare(sessionId, meta === undefined ? {} : { meta }), agent = { id: session.id, session, status: 'idle', ctx }
    const detach = ctx.effect(() => ctx.sessions.enter(session)); ctx.sessions.announce(session)
    try { (await setup?.(ctx, agent))?.commit() } catch (error) { await detach(); throw error }
    const unregister = await ctx.agents.register(agent)
    return { agent, dispose: async () => { await unregister(); await detach() } }
  } })
  const workspace = { id: 'w1', path: join(folder, 'work'), sessionIds: [], async attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id) } }
  ctx.provide('workspaceRegistry', { get: id => id === 'w1' ? workspace : undefined, list: () => [workspace], archivedSessionIds: [],
    resolveByPath: async path => path === workspace.path ? workspace : undefined })
  await ctx.plugin(Access.default)
  ctx.provide('workainIdentity', { organizationId: ORG }); await ctx.plugin(Tenancy)
  const scope = () => ctx.tenantScope.put({ tenantId: ORG, sessionIds: workspace.sessionIds.map(String), workspaceIds: ['w1'], roles: {}, fetchedAtMs: Date.now() })
  scope()
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'p', model: 'm' }), saveSelection: async () => {} })
  ctx.provide('llm', { listModels: async () => [{ id: 'm', name: 'm' }], listProviders: () => [{ id: 'p', name: 'p' }] })
  ctx.provide('attachments', { imageLimits: {}, admitPromptContent: async content => content })
  ctx.provide('fileUploads', { registerAgentResolver: () => () => {}, resolve: () => undefined, retirePrompt() {}, bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }) })
  class SessionQuery extends Query.default { searchSessions() { throw new Error('no search') } searchEvents() { throw new Error('no search') } }
  new SessionQuery(ctx)
  await ctx.plugin(Gateway.default)
  await new (class extends Controller.default { start() { return this[Service.init]() } })(ctx, {}).start()
  await ctx.plugin(OrgScope, OrgScope.Config({ refreshMs: 10_000, ...(listPrepared === undefined ? {} : { listPreparedSessions: listPrepared }) }))
  ctx.typert.resources.register('workspace', { field: 'workspaceId' })
  const plugin = ctx.plugin({ name: 'better-workspace', apply: own => { installWorkspacePresetInheritance(own, { getOverrides: () => preset === undefined ? {} : { w1: preset } }) } })
  await plugin
  // Builds up to 58 do not ask whose empty session it is.
  const records = Object.hasOwn(OrgScope, 'emptySessionProjection')
  for (let i = 0; i < 200 && records && ctx.get('blankSessionPolicy') === undefined; i++) await new Promise(resolve => { setTimeout(resolve, 5) })
  const events = id => ctx.sessions.get(id).snapshotEvents()
  return {
    ctx, plugin, records, workspace, modeOf: id => modes.stateOf(ctx.sessions.get(id)),
    async create(principal, request = {}) {
      scope()
      return (await ctx.typertGateway.invoke({
        peer: { id: 'page', ctx, principal, interactions: 'answer', signal: new AbortController().signal, dispose: async () => {} },
        namespace: 'session', method: 'create', args: { request: { ...request.cwd === undefined && { workspaceId: 'w1' }, ...request } },
      })).sessionId
    },
    startedBy: id => events(id).filter(event => JSON.stringify(event).includes(STARTED_BY)).map(event => /"subjectId":"([^"]+)"/.exec(JSON.stringify(event))?.[1]),
    title: (id, title) => { ctx.sessions.get(id).append('session/title', { title, messageSeqs: [], source: { kind: 'user' } }) },
  }
}

for (const [what, preset, request, mode] of [
  ['with the preset of the workspace', 'accountant', {}, 'accountant'],
  ['with a preset of the workspace that is gone', 'removed', {}, 'standard'],
  ['with a preset that the request names', 'accountant', { agentPreset: 'lawyer' }, 'lawyer'],
  ['in a workspace without a preset', undefined, {}, 'standard'],
]) test(`two people ${what}: each session records who started it, and is found again`, { skip }, async (t) => {
  const h = await host(t, preset), anna = await h.create(ANNA, request), boris = await h.create(BORIS, { ...request, sessionId: anna })
  assert.deepEqual([h.modeOf(anna), h.modeOf(boris)], [mode, mode])
  if (!h.records) return t.diagnostic('this dsh does not record who starts a session')
  assert.notEqual(boris, anna); assert.deepEqual([h.startedBy(anna), h.startedBy(boris)], [['person-a'], ['person-b']])
  assert.deepEqual([await h.create(ANNA, { ...request, sessionId: anna }), await h.create(BORIS, { ...request, sessionId: anna })], [anna, boris])
  assert.deepEqual(h.workspace.sessionIds, [anna, boris])
})
