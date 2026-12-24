/** Workain fork: archiving, restoring and stopping a session with its child sessions (dsh-automation-plugins#45). MIT, see LICENSE. */
window.__ModuleLoader__.load({
  id: '@workain/dsh-better-workspace', chunk: 'client.subtree.js',
  factory: () => {
    // What session-messenger adds to the Host's archive check: the sessions
    // below that work, and one item for each message that waits.
    const WORKING = 'child-session'
    const WAITING = 'waiting-message'
    // A number for a hint must not hold up an archive.
    const READ_LIMIT_MS = 1500

    /** Everything below `top`, both levels, the nearest first, archived sessions included. */
    const below = (origins, top) => {
      const kids = new Map()
      for (const [id, parent] of origins || []) kids.set(parent, [...(kids.get(parent) || []), id])
      const found = new Set([top])
      for (const id of found) for (const kid of kids.get(id) || []) found.add(kid)
      found.delete(top)
      return [...found]
    }

    /** The Host's refusal because something still works: its list, or null for any other failure. */
    const activityOf = (reason) => {
      if (!reason || reason.name !== 'WorkspaceArchiveError') return null
      const failure = reason.rpcError
      if (!failure) return []
      if (failure.code !== 'workspace/session-active') return null
      return (failure.details && failure.details.activity) || []
    }
    const textOf = (reason) => (reason instanceof Error ? reason.message : String((reason && reason.message) || reason || 'unknown error'))

    /**
     * Uses dsh's own calls, one per session, so the Host checks the person's
     * right for each of them.
     *
     * @param read - () => { origins, archivedIds, works(id) }, always the newest snapshot.
     * @param archive - (id, options?) => Promise, @param unarchive - (id) => Promise.
     * @param remote - () => the Host's `remote.session` face, or null.
     */
    const create = ({ read, archive, unarchive, remote, readLimit = READ_LIMIT_MS }) => {
      const busy = new Set()

      /**
       * What each archive of this page took along: the session -> the ids in the order of the archive, and whether the list of the Host
       * has shown them as archived. The Host keeps no such record, and its archive order does not say what went together. So this is
       * known until the page is loaded again.
       */
      const runs = new Map()
      const remember = (run) => {
        if (run.done.includes(run.top)) runs.set(run.top, new Map(run.done.map((id) => [id, false])))
        // The list may show them already, and nothing need change in it before somebody restores one.
        noteArchived()
      }
      /** Call after each change of the Host's list. Whatever somebody restored, here or elsewhere, no longer belongs to its archive. */
      const noteArchived = () => {
        const archived = new Set(read().archivedIds)
        for (const [top, ids] of runs) {
          for (const [id, shown] of ids) if (archived.has(id)) ids.set(id, true); else if (shown) ids.delete(id)
          if (!ids.has(top)) runs.delete(top)
        }
      }

      /** How many messages wait in these sessions. What cannot be read in time does not count. */
      const waitingIn = async (ids) => {
        const face = remote()
        if (!face || typeof face.projections !== 'function') return 0
        let total = 0
        let timer
        const reads = ids.map(async (id) => {
          try {
            const result = await face.projections({ sessionId: id })
            const inbox = result && result.ok && result.value && result.value.values && result.value.values.inbox
            for (const queue of ['next-turn', 'next-step']) if (inbox && Array.isArray(inbox[queue])) total += inbox[queue].length
          } catch { /* a hint only */ }
        })
        await Promise.race([Promise.all(reads), new Promise((resolve) => { timer = setTimeout(resolve, readLimit) })])
        clearTimeout(timer)
        return total
      }

      const put = async (id, stopping) => {
        try {
          await (stopping ? archive(id, { stopActivity: true }) : archive(id))
          return {}
        } catch (reason) {
          const activity = activityOf(reason)
          if (activity) return { activity }
          // The answer may have been lost on the way although the Host did it.
          return read().archivedIds.includes(id) ? {} : { reason: textOf(reason) }
        }
      }

      /**
       * The lowest sessions go first and `top` goes last, so an interruption
       * leaves `top` in the list, and archiving it again finishes the rest.
       */
      const advance = async (run) => {
        const { top } = run
        const stays = new Map()
        const keep = (id, reason) => {
          stays.set(id, reason)
          // Nothing may lose the session it belongs to: whatever is above stays.
          const { origins } = read()
          for (let up = origins && origins.get(id); up !== undefined && up !== top && !stays.has(up); up = origins.get(up)) stays.set(up, null)
          if (id !== top) stays.set(top, null)
        }
        const ask = async (from, activity) => {
          let list = activity
          if (from !== top) {
            // Only the check on `top` names everything that works below it.
            // It changes nothing, because what refused just now still works.
            const all = run.done.includes(top) ? {} : await put(top, false)
            if (all.activity) list = all.activity
            else {
              if (!all.reason && !run.done.includes(top)) run.done.push(top)
              list = activity.filter(({ kind }) => kind === WORKING || kind === WAITING)
            }
          }
          const items = (kind) => list.filter((entry) => entry.kind === kind).flatMap((entry) => entry.items || [])
          const working = items(WORKING)
          if (from !== top && !working.some(({ id }) => id === from)) working.unshift({ id: from })
          // The Host names only what is in the same workspace. The page sees the others too.
          const { origins, archivedIds, works } = read()
          for (const id of below(origins, top)) {
            if (works(id) && !archivedIds.includes(id) && !stays.has(id) && !working.some((item) => item.id === id)) working.push({ id })
          }
          for (const { id } of working) run.known.add(id)
          run.asked = true
          return { status: 'ask', run, own: list.filter(({ kind }) => kind !== WORKING && kind !== WAITING), working, waiting: items(WAITING) }
        }

        for (;;) {
          const { origins, archivedIds, works } = read()
          const lower = below(origins, top).reverse()
          const open = [...[...run.known].filter((id) => !lower.includes(id)), ...lower]
            .filter((id) => !archivedIds.includes(id) && !run.done.includes(id) && !stays.has(id))
          if (open.length === 0) {
            if (stays.has(top) || run.done.includes(top) || archivedIds.includes(top)) break
            const { activity, reason } = await put(top, run.own)
            if (activity) return ask(top, activity)
            if (reason) keep(top, reason)
            else run.done.push(top)
            // Once more: a child may have been started meanwhile.
            continue
          }
          // Unconfirmed work first: the question comes before anything changed.
          const next = open.find((id) => !run.named.has(id) && works(id)) || open[0]
          const { activity, reason } = await put(next, run.named.has(next))
          if (activity) return ask(next, activity)
          if (reason) keep(next, reason)
          else run.done.push(next)
        }
        remember(run)
        const left = [...stays].filter(([, reason]) => reason !== null).map(([id, reason]) => ({ id, reason }))
        return left.length > 0 ? { status: 'left', left } : { status: 'done', waiting: run.asked ? 0 : run.waiting }
      }

      /** One change per session at a time: a second click changes nothing. */
      const once = async (top, work) => {
        if (busy.has(top)) return { status: 'busy' }
        busy.add(top)
        try { return await work() } finally { busy.delete(top) }
      }
      const each = async (ids, work) => {
        const left = []
        for (const id of ids) try { await work(id) } catch (reason) { left.push({ id, reason: textOf(reason) }) }
        return left.length > 0 ? { status: 'left', left } : { status: 'done' }
      }

      return {
        /** Sessions below that are not archived. */
        liveBelow: (top) => { const { origins, archivedIds } = read(); return below(origins, top).filter((id) => !archivedIds.includes(id)) },
        /**
         * @returns { status: 'done', waiting } | { status: 'left', left: [{ id, reason }] } | { status: 'busy' } |
         *   { status: 'ask', own, working, waiting, run }: call `confirm` or `cancel` with it.
         */
        archive: (top) => once(top, async () => {
          const { origins, archivedIds } = read()
          const lower = below(origins, top).filter((id) => !archivedIds.includes(id))
          const waiting = await waitingIn([top, ...lower])
          return advance({ top, waiting, done: [], known: new Set(), named: new Set(), own: false, asked: false })
        }),
        /** Stop and archive what the question named. Other work that began since then is asked about again. */
        confirm: ({ run, own, working }) => once(run.top, () => {
          for (const { id } of working) run.named.add(id)
          if (own.length > 0) run.own = true
          return advance(run)
        }),
        /** "No" to the question: what this attempt had archived comes back. */
        cancel: ({ run }) => once(run.top, () => each(run.done.splice(0).reverse(), unarchive)),
        /** The question went away without an answer: nothing more happens. @returns what this attempt had archived. */
        abandon: ({ run }) => { remember(run); return [...run.done] },
        noteArchived,
        /**
         * Restore a session and exactly what its archive took along.
         * @returns also `archived`: how many sessions below stay archived, because they did not go along or because that is not known.
         */
        restore: (top) => once(top, async () => {
          const ids = runs.get(top)
          // `top` last, so that repeating restores what an interruption left.
          const result = await each([...(ids ? [...ids.keys()].filter((id) => id !== top).reverse() : []), top], unarchive)
          if (ids && result.status === 'done') runs.delete(top)
          const { origins, archivedIds } = read()
          return { ...result, archived: below(origins, top).filter((id) => archivedIds.includes(id) && !(ids && ids.has(id))).length }
        }),
        canStop: () => { const face = remote(); return !!face && typeof face.cancel === 'function' },
        /** Stop the turns of a session and of everything below it, like the page's stop. */
        stop: (top) => once(top, async () => {
          const { origins, archivedIds, works } = read()
          const ids = [top, ...below(origins, top)].filter((id) => !archivedIds.includes(id) && works(id))
          const face = remote()
          const left = []
          // From the top down and without waiting in between, so that no parent starts new work.
          await Promise.all(ids.map(async (id) => {
            try {
              const result = await face.cancel({ sessionId: id })
              // Not loaded on the Host: there is no turn to stop.
              if (!result.ok && result.error.code !== 'session/not-found') left.push({ id, reason: textOf(result.error) })
            } catch (reason) { left.push({ id, reason: textOf(reason) }) }
          }))
          return left.length > 0 ? { status: 'left', left } : { status: 'done' }
        }),
      }
    }

    /**
     * Take over two methods of the page's one `uiWorkspace` service. dsh's row
     * menu, its row button, its shortcut and the "undo" of its notice all end
     * there and offer no other place to add the child sessions.
     *
     * @param methods - ({ archive, unarchive }: the service's own) => { archiveSession, unarchiveSession }.
     * @returns what gives the service its own methods back.
     */
    const attach = (service, methods) => {
      // cordis hands out a proxy per plugin; dsh itself calls the object behind it.
      const target = service[Symbol.for('cordis.original')] || service
      const own = { archiveSession: target.archiveSession, unarchiveSession: target.unarchiveSession }
      const ours = methods({
        archive: async (...args) => own.archiveSession.apply(target, args),
        unarchive: async (id) => own.unarchiveSession.call(target, id),
      })
      const undo = []
      for (const name of Object.keys(own)) {
        if (typeof own[name] !== 'function') continue
        const before = Object.getOwnPropertyDescriptor(target, name)
        Object.defineProperty(target, name, { value: ours[name], configurable: true, writable: true, enumerable: true })
        undo.push(() => {
          // Somebody else may have done the same after us: leave theirs alone.
          if (target[name] !== ours[name]) return
          if (before) Object.defineProperty(target, name, before)
          else delete target[name]
        })
      }
      return () => { for (const step of undo.splice(0)) step() }
    }
    return { WORKING, WAITING, below, create, attach }
  },
})
