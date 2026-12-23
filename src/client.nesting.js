/** Workain fork: child sessions under the session that started them (harness-control#2855). MIT, see LICENSE. */
window.__ModuleLoader__.load({
  id: '@workain/dsh-better-workspace', chunk: 'client.nesting.js',
  factory: () => {
    // Summary projection written by session-messenger: { parentSessionId, depth } | null.
    const ORIGIN_KEY = 'workainSession/origin'

    /** Child id -> parent id, or null when no session carries the projection. */
    const originsOf = (byId) => {
      let origins = null
      for (const id of Object.keys(byId || {})) {
        const origin = byId[id] && byId[id].projectionValues && byId[id].projectionValues[ORIGIN_KEY]
        const parent = origin && origin.parentSessionId
        if (typeof parent !== 'string' || parent === '') continue
        if (!origins) origins = new Map()
        origins.set(id, parent)
      }
      return origins
    }

    /** Remove every edge that is part of a circle; what hangs off it stays attached. */
    const cutCircles = (up) => {
      const settled = new Set()
      for (const start of [...up.keys()]) {
        const path = []
        const onPath = new Map()
        let id = start
        while (up.has(id) && !settled.has(id) && !onPath.has(id)) {
          onPath.set(id, path.length)
          path.push(id)
          id = up.get(id)
        }
        if (onPath.has(id)) for (const member of path.slice(onPath.get(id))) up.delete(member)
        for (const seen of path) settled.add(seen)
      }
    }

    /**
     * Visible rows in, a forest out. Pure: input rows are never changed, and a
     * row without any relation comes back as the same object.
     *
     * @param scopes - [{ id, rows, flat }]: one per workspace plus the ungrouped
     *   bucket. `flat` scopes (archived-only) neither nest nor take second rows.
     * @param origins - child id -> parent id.
     * @param options - { currentId, stateOf(row), rankOf(state) }.
     * @returns Map scope id -> top-level rows. Added fields:
     *   kids       child rows, in the order the scope lists them, second rows last
     *   below      rows hidden while this one is collapsed
     *   ownBelow   the same without second rows, so sessions are counted once
     *   kidState   strongest status below
     *   kidActive  something below runs, waits, is unread or is open
     *   kidCurrent the open session is below
     *   startedBy  parent id, on a child that is not shown under its parent
     *   elsewhere, under   on a second row: the child's own scope, the parent id
     */
    const nest = (scopes, origins, { currentId, stateOf = () => null, rankOf = () => 0 } = {}) => {
      const places = scopes.map((scope) => ({
        scope, rows: new Map(scope.rows.map((row) => [row.id, row])), up: new Map(), marks: new Map(), nodes: new Map(),
      }))
      const home = new Map()
      for (const place of places) for (const id of place.rows.keys()) if (!home.has(id)) home.set(id, place)
      const nodeOf = (place, id) => {
        let node = place.nodes.get(id)
        if (!node) place.nodes.set(id, node = { ...place.rows.get(id) })
        return node
      }
      const adopt = (parent, kid) => { (parent.kids || (parent.kids = [])).push(kid) }

      const secondRows = []
      for (const place of places) {
        if (place.scope.flat) continue
        for (const row of place.rows.values()) {
          const parent = origins.get(row.id)
          if (parent === undefined || parent === row.id) continue
          if (place.rows.has(parent)) {
            // A pinned child was put in the pinned block on purpose: it stays a
            // row of its own there and is no part of its parent's number or dot.
            if (row.pinned) place.marks.set(row.id, parent)
            else place.up.set(row.id, parent)
            continue
          }
          const other = home.get(parent)
          if (other && !other.scope.flat) secondRows.push([other, parent, { ...row, elsewhere: place.scope.id, under: parent }])
          else place.marks.set(row.id, parent)
        }
        cutCircles(place.up)
      }
      for (const place of places) {
        for (const id of place.rows.keys()) {
          if (place.up.has(id)) adopt(nodeOf(place, place.up.get(id)), nodeOf(place, id))
          else if (place.marks.has(id)) nodeOf(place, id).startedBy = place.marks.get(id)
        }
      }
      for (const [place, parent, row] of secondRows) adopt(nodeOf(place, parent), row)

      const forest = new Map()
      for (const place of places) {
        const roots = place.scope.rows.filter((row) => !place.up.has(row.id)).map((row) => place.nodes.get(row.id) || row)
        // Parents come before their children here, so backwards is bottom-up.
        const order = roots.filter((row) => row.kids)
        for (let at = 0; at < order.length; at++) for (const kid of order[at].kids) if (kid.kids) order.push(kid)
        for (let at = order.length - 1; at >= 0; at--) {
          const node = order[at]
          node.below = 0
          node.ownBelow = 0
          node.kidState = null
          node.kidActive = false
          node.kidCurrent = false
          for (const kid of node.kids) {
            node.below += 1 + (kid.below || 0)
            if (kid.elsewhere === undefined) node.ownBelow += 1 + (kid.ownBelow || 0)
            for (const state of [stateOf(kid), kid.kidState]) if (rankOf(state) > rankOf(node.kidState)) node.kidState = state
            if (kid.kidActive || kid.running || kid.subagents > 0 || kid.pending || kid.completed || kid.id === currentId) node.kidActive = true
            if (kid.kidCurrent || kid.id === currentId) node.kidCurrent = true
          }
        }
        forest.set(place.scope.id, roots)
      }
      return forest
    }
    return { ORIGIN_KEY, originsOf, nest }
  },
})
