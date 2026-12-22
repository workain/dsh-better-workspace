import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

// Profile packages need not hoist Host peers. Resolve Cordis from the verified
// running Host, not this bundle's pnpm directory (which may have no Cordis).
export async function hostService() {
  const anchor = process.env.DSH_INSTALL_DIR;
  const entry = process.argv[1];
  if ((!anchor || !path.isAbsolute(anchor)) && (!entry || !path.isAbsolute(entry))) throw new Error('Cannot locate running DSH Host');
  const requireHost = createRequire(anchor && path.isAbsolute(anchor) ? path.join(anchor, 'package.json') : entry);
  if (requireHost('@deepseek-ai/dsh/package.json').name !== '@deepseek-ai/dsh') throw new Error('Invalid DSH Host anchor');
  return (await import(requireHost.resolve('@deepseek-ai/cordis'))).Service;
}

// A soft dependency lets the sidebar keep working before ConfigEditor arrives.
// Capture the actual owning entry: the injection fiber has no Loader entry.
export function mountSettingsHierarchy(ctx, config) {
  const owner = ctx;
  return ctx.inject(['configEditor'], async scoped => {
    const Service = await hostService();
    await installSettingsHierarchy(scoped, config, Service, { owner });
  });
}

export const validSettingsId = value => typeof value === 'string' && /^wfg-[a-f0-9-]{36}$/.test(value);
const pathOf = value => Array.isArray(value) && value.length <= 48 && value.every(s => typeof s === 'string' && s.length > 0 && s.length <= 512) ? value : [];

// Idempotent metadata-only migration. Existing importer fields are retained.
// IDs do not grant rights and are never used as HC folder/workspace identities.
export function withGroupIdentities(current, uuid = randomUUID) {
  const groups = [], paths = new Set(), ids = new Set();
  const add = (path, original = {}) => {
    const key = JSON.stringify(path);
    if (!path.length || paths.has(key)) return;
    paths.add(key);
    let settingsId = original.settingsId;
    if (!validSettingsId(settingsId) || ids.has(settingsId)) settingsId = 'wfg-' + uuid();
    ids.add(settingsId);
    groups.push({ ...original, path: [...path], settingsId });
  };
  const original = Array.isArray(current.groups) ? current.groups : [];
  // Preserve leaf IDs first, then materialize missing implicit ancestors.
  for (const group of original) add(pathOf(group?.path), group);
  for (const group of [...original, ...Object.values(current.workspaceGroups || {}).map(path => ({ path }))]) {
    const parts = pathOf(group?.path);
    for (let n = 1; n <= parts.length; n++) add(parts.slice(0, n));
  }
  return JSON.stringify(groups) === JSON.stringify(current.groups || []) ? current : { ...current, groups };
}

export async function installSettingsHierarchy(ctx, config, Service, { owner = ctx } = {}) {
  const read = key => typeof config?.[key]?.get === 'function' ? config[key].get() : config?.[key];
  const snapshot = () => ({ groups: structuredClone(read('groups') || []), workspaceGroups: structuredClone(read('workspaceGroups') || {}) });
  const editor = ctx.get('configEditor'), entry = owner.fiber?.entry;
  if (!editor || entry === undefined) throw new Error('Folder identity migration requires the native config editor');
  // Only the owning Host edits persisted group metadata. ConfigEditor rejects
  // edits while apply() is LOADING: defer until this fiber becomes ACTIVE.
  let pending = null;
  const normalize = () => {
    const value = snapshot();
    if (owner.fiber.state !== 2 || pending || withGroupIdentities(value) === value) return pending;
    pending = editor.edit(entry, current => withGroupIdentities(current))
      .catch(error => console.warn('[dsh-better-workspace] folder identity migration refused:', error.message))
      .finally(() => { pending = null; });
    return pending;
  };
  ctx.on('internal/status', fiber => {
    // Installed Cordis FiberState.ACTIVE = 2 (const enum, no runtime export).
    if (fiber === owner.fiber && fiber.state === 2) void normalize();
  });
  class Hierarchy extends Service {
    constructor(context) { super(context, 'betterWorkspaceSettingsHierarchy'); }
    snapshot() {
      const value = snapshot();
      // Importers may replace legacy declarations after activation. Normalize
      // through the owning native editor, never fabricate an in-memory ID.
      if (withGroupIdentities(value) !== value && !pending) {
        void normalize();
      }
      return value;
    }
  }
  const service = new Hierarchy(ctx);
  // With async imports or a late ConfigEditor, the owner can already be ACTIVE.
  // Start automatically now; never require a future settings RPC to migrate.
  void normalize();
  return service;
}
