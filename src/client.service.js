/** Explicit managing-session binding, persisted only through native ConfigForm. MIT. */
window.__ModuleLoader__.load({
  id: '@workain/dsh-better-workspace', chunk: 'client.service.js',
  factory: (require) => {
    const React = require('react'), E = React.createElement
    const ui = require('@deepseek-ai/dsh-client-ui-primitives')
    const EMPTY = Object.freeze({ status: 'unavailable', writable: false })
    // The managing session is off for now (operator, 2026-12-28): no menu item, and a click on a workspace
    // name opens no picker and no assigned session. The code and the stored assignments stay.
    const MANAGER_SHOWN = false
    // The start page of the organization belongs to another plugin, which offers no call for it: it takes the
    // click on the product's name in the corner. Without a page for this person that click would go on to
    // dsh's own corner, which starts a new chat for an administrator, so ask first.
    // A start page plugin that knows pages of folders takes the event below instead, for this workspace.
    const openStartPage = async (doc, request, MouseEventType, workspaceId) => {
      const name = doc.querySelector('[data-slot="sidebar.brand.name"]')
      const organization = doc.getElementById('__hc_door_id')?.getAttribute('data-hc-ws')
      if (!name || !/^\d+$/.test(organization || '')) return false
      try {
        const response = await request(new URL('/_frontdoor/hc/api/org/landing', doc.baseURI).href, {
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'X-Workain-Expected-Workspace': organization },
        })
        if (!response.ok || !(await response.json())?.landing) return false
      } catch { return false }
      const asked = new doc.defaultView.CustomEvent('workain:start-page', { cancelable: true, detail: { workspaceId } })
      if (!doc.dispatchEvent(asked)) return true
      return !name.dispatchEvent(new MouseEventType('click', { bubbles: true, cancelable: true }))
    }
    const resolve = (workspace, id, byId, archived) => {
      if (!id) return { reason: 'unassigned' }
      const s = byId && byId[id]
      if (!s || s.blank === true) return { reason: 'missing' }
      if (!workspace || !(workspace.sessionIds || []).includes(id) || s.origin === 'subagent') return { reason: 'foreign' }
      if (archived.has(id)) return { reason: 'archived' }
      return { id, summary: s }
    }
    const createBindingStore = (validate = async () => true) => {
      let form = null, off = null, state = EMPTY
      const listeners = new Set()
      const publish = () => { state = form ? form.getSnapshot() : EMPTY; for (const fn of listeners) fn() }
      return {
        getSnapshot: () => state,
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
        attach(next) { if (off) off(); form = next; off = next ? next.subscribe(publish) : null; publish() },
        async save(workspaceId, sessionId, expectedRevision, bindingKey = workspaceId) {
          if (!form || state.status !== 'ready' || !state.writable) throw new Error('settings-unavailable')
          if (sessionId && !await validate(workspaceId, sessionId, bindingKey)) throw new Error('session-unavailable')
          // Path operation + explicit namespace revision prevents one browser
          // overwriting another browser's binding using a stale map snapshot.
          const accepted = await form.mutate([{ op: sessionId ? 'set' : 'unset',
            path: ['serviceSessions', bindingKey], ...(sessionId ? { value: sessionId } : {}) }], expectedRevision)
          if (!accepted) throw new Error('settings-refused')
        },
        // Generic path operations on this plugin's profile Config (workspace
        // groups from settings). Guarded by the snapshot's revision exactly like
        // the binding write above, so a stale browser cannot overwrite a newer map.
        async mutate(ops) {
          if (!form || state.status !== 'ready' || !state.writable) throw new Error('settings-unavailable')
          const accepted = await form.mutate(ops, state.revision)
          if (!accepted) throw new Error('settings-refused')
        },
      }
    }
    function Picker({ store, workspace, initialSessionId, bindingKey, byId, archived, titleOf, MenuPicker, t, onClose }) {
      const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
      const bindings = snapshot.value && snapshot.value.serviceSessions || {}
      const key = bindingKey || workspace.workspaceId
      const [selected, setSelected] = React.useState(resolve(workspace, initialSessionId, byId, archived).id || bindings[key] || '')
      const [revision] = React.useState(snapshot.revision)
      const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('')
      const candidates = (workspace.sessionIds || []).filter(id => resolve(workspace, id, byId, archived).id)
      const current = resolve(workspace, bindings[key], byId, archived)
      const save = async () => {
        if (busy) return
        if (selected && !resolve(workspace, selected, byId, archived).id) { setError(t('service.missing')); return }
        setBusy(true); setError('')
        try { await store.save(workspace.workspaceId, selected, revision, key); onClose() }
        catch { setError(t('service.writeError')); setBusy(false) }
      }
      return E(ui.Modal, { open: true, title: t('service.choose'), closeLabel: t('close'), onClose: busy ? () => {} : onClose },
        E('div', { className: 'bw-modal-body' },
        E('p', null, t('service.' + (current.reason || 'assigned'))),
        E(MenuPicker, { title: t('service.choose'), value: selected, t,
          options: [{ value: '', label: t('service.clear') }, ...candidates.map(id => ({ value: id, label: titleOf(id, byId[id]) }))],
          onPick: value => { if (!busy) setSelected(value) }, placeholder: t('service.choose'),
        }),
        error ? E('p', { role: 'alert' }, error) : null,
        E('div', { className: 'bw-dialog-actions' },
          E('button', { type: 'button', disabled: busy, onClick: onClose }, t('cancel')),
          E('button', { type: 'button', disabled: busy || revision === undefined || snapshot.status !== 'ready' || !snapshot.writable, onClick: save }, t('confirm')))))
    }
    return { managerShown: MANAGER_SHOWN, openStartPage, resolve, createBindingStore, Picker }
  },
})
