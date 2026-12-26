// harness-control#2855: the pure forest behind nested child sessions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chunk } from './chunks.mjs'

const { originsOf, shownOriginsOf, blankParentsOf, nest } = chunk('nesting')
const RANK = { warning: 3, ongoing: 2, done: 1 }
const options = { stateOf: (row) => row.state || null, rankOf: (state) => RANK[state] || 0 }
const row = (id, more = {}) => ({ id, ...more })
const scope = (id, rows, flat = false) => ({ id, rows, flat })
const links = (edges) => new Map(Object.entries(edges))

/** Readable form: 'p(a b(c) d@w2)' -- '@' marks a second row, '^' the "started by" mark. */
const draw = (rows) => [...rows].map((r) => r.id
  + (r.elsewhere === undefined ? '' : '@' + r.elsewhere)
  + (r.startedBy === undefined ? '' : '^' + r.startedBy)
  + (r.kids ? '(' + draw(r.kids) + ')' : '')).join(' ')
const build = (scopes, edges, more) => {
  const forest = nest(scopes, links(edges), { ...options, ...more })
  // Every test doubles as an orphan test: sessions in = sessions shown, once
  // each. Second rows are not sessions.
  for (const { id, rows } of scopes) {
    const shown = []
    const walk = (list) => { for (const r of list) { if (r.elsewhere === undefined) shown.push(r.id); walk(r.kids || []) } }
    walk(forest.get(id))
    assert.deepEqual(shown.sort(), rows.map((r) => r.id).sort(), 'no session lost or doubled in ' + id)
  }
  return forest
}
const one = (rows, edges, more) => draw(build([scope('w1', rows)], edges, more).get('w1'))

test('the projection is read from the list row; anything else is no origin', () => {
  const of = (value) => ({ projectionValues: { 'workainSession/origin': value } })
  assert.equal(originsOf(undefined), null)
  assert.equal(originsOf({ a: {}, b: of(null), c: of({}), d: of({ parentSessionId: '' }), e: of({ parentSessionId: 7 }), f: undefined }), null)
  assert.deepEqual([...originsOf({ a: of({ parentSessionId: 'p', depth: 1 }), b: {} })], [['a', 'p']])
})

// The value as session-messenger builds it (workain/dsh-automation-plugins
// c3037dd, packages/dsh-session-messenger/children.js, `originDefinition`):
//   view: ({ record }) => record?.child ? { parentSessionId, depth } : null
// checked there by a strict schema, so there are no other fields.
test('exactly the data session-messenger writes: a child, an ordinary session, a fork, a row that lost its parent', () => {
  const KEY = 'workainSession/origin'
  const byId = {
    a: { id: 'a', projectionValues: { [KEY]: null } },
    child: { id: 'child', projectionValues: { [KEY]: { parentSessionId: 'a', depth: 1 } } },
    // Made by an agent without `child`: it has a record, the row says null.
    ordinary: { id: 'ordinary', projectionValues: { [KEY]: null } },
    // A fork of the child: the inherited record does not count.
    fork: { id: 'fork', projectionValues: { [KEY]: null } },
    // Not in the projection cache (yet): the key is missing, not null.
    cold: { id: 'cold', projectionValues: {} },
  }
  const origins = originsOf(byId)
  assert.deepEqual([...origins], [['child', 'a']])
  assert.equal(draw(build([scope('w1', Object.keys(byId).map((id) => row(id)))], Object.fromEntries(origins)).get('w1')), 'a(child) ordinary fork cold')
  // The repair wrote the row; after a reload the list has the parent.
  byId.cold.projectionValues = { [KEY]: { parentSessionId: 'a', depth: 1 } }
  assert.deepEqual([...originsOf(byId)], [['child', 'a'], ['cold', 'a']])
})

// harness-control#3069: chats started from a start page. Same shape, other key.
const both = (messenger, startPage) => ({ projectionValues: {
  ...(messenger === undefined ? {} : { 'workainSession/origin': messenger }),
  ...(startPage === undefined ? {} : { 'workainLanding/origin': startPage }),
} })
const from = (parentSessionId) => ({ parentSessionId, depth: 1 })

test('start page record: drawn like a child, and the record of session-messenger wins', () => {
  const byId = { only: both(undefined, from('s')), two: both(from('m'), from('s')), plain: both(null, from('s')), none: both(null, null), odd: both(undefined, from(7)), empty: both(undefined, from('')), bare: {} }
  assert.deepEqual([...shownOriginsOf(byId)], [['only', 's'], ['two', 'm'], ['plain', 's']])
  assert.equal(shownOriginsOf({ a: {}, b: both(null, null) }), null)
})

test('start page record: archiving, restoring and stopping do not see it', () => {
  assert.equal(originsOf({ only: both(undefined, from('s')) }), null)
  assert.deepEqual([...originsOf({ two: both(from('m'), from('s')) })], [['two', 'm']])
})

test('a circle across both records is cut like any other', () => {
  const byId = { a: both(from('b')), b: both(undefined, from('a')), c: both(undefined, from('a')) }
  assert.equal(one([row('a'), row('b'), row('c')], Object.fromEntries(shownOriginsOf(byId))), 'a(c) b')
})

test('blank parents: kept by a child with a row, up through blank ones, never in a circle', () => {
  const of = (edges, blank, shown) => {
    const kept = blankParentsOf(edges && links(edges), (id) => blank.includes(id), (id, asParent) => (asParent ? !shown.includes('-' + id) : shown.includes(id)))
    return kept && [...kept].sort()
  }
  assert.equal(of(null, ['p'], []), null)
  assert.deepEqual(of({ a: 'p', b: 'q' }, ['p', 'q'], ['a']), ['p'])
  assert.equal(of({ a: 'p' }, ['p'], []), null, 'the child has no row')
  assert.equal(of({ a: 'p' }, ['p'], ['a', '-p']), null, 'the parent is filtered itself')
  assert.equal(of({ a: 'p' }, [], ['a']), null, 'a parent that is not blank needs no help')
  assert.deepEqual(of({ a: 'p', p: 'q' }, ['p', 'q'], ['a']), ['p', 'q'])
  assert.equal(of({ a: 'p', p: 'a' }, ['p'], ['a']), null)
})

test('blank parents: without a blank parent no session is asked', () => {
  blankParentsOf(links({ a: 'p' }), () => false, () => assert.fail('asked'))
})

test('children go under their parent, in list order, whatever the input order', () => {
  const edges = { a: 'p', b: 'p', c: 'b' }
  assert.equal(one([row('p'), row('a'), row('b'), row('c'), row('x')], edges), 'p(a b(c)) x')
  assert.equal(one([row('c'), row('b'), row('x'), row('a'), row('p')], edges), 'x p(b(c) a)')
})

test('rows without a relation come back as the same objects and nothing is changed', () => {
  const rows = [row('p'), row('a'), row('x')].map(Object.freeze)
  const [p, x] = build([scope('w1', rows)], { a: 'p' }).get('w1')
  assert.equal(x, rows[2])
  assert.notEqual(p, rows[0])
  assert.equal(rows[0].kids, undefined)
})

test('a missing, archived or filtered parent leaves a marked top-level row', () => {
  assert.equal(one([row('a'), row('b')], { a: 'gone' }), 'a^gone b')
})

test('a session that names itself, and circles, stay on the top level', () => {
  assert.equal(one([row('a'), row('b')], { a: 'a' }), 'a b')
  assert.equal(one([row('a'), row('b')], { a: 'b', b: 'a' }), 'a b')
  // What hangs off a circle keeps its place; the order of the input is no factor.
  const edges = { a: 'b', b: 'c', c: 'a', d: 'a', e: 'd' }
  assert.equal(one([row('a'), row('b'), row('c'), row('d'), row('e')], edges), 'a(d(e)) b c')
  assert.equal(one([row('e'), row('d'), row('c'), row('b'), row('a')], edges), 'c b a(d(e))')
})

test('a parent in another workspace gets a second row, the child stays at home', () => {
  const forest = build([scope('w1', [row('p'), row('k')]), scope('w2', [row('a'), row('g')]), scope(null, [row('u')])],
    { a: 'p', k: 'p', g: 'a', u: 'p' })
  assert.equal(draw(forest.get('w1')), 'p(k a@w2 u@null)')
  assert.equal(draw(forest.get('w2')), 'a(g)')
  assert.equal(draw(forest.get(null)), 'u')
  const [p] = forest.get('w1')
  assert.equal(p.below, 3)
  assert.equal(p.ownBelow, 1, 'second rows are not counted as sessions')
})

test('a circle across workspaces ends at the second rows', () => {
  const forest = build([scope('w1', [row('a')]), scope('w2', [row('b')])], { a: 'b', b: 'a' })
  assert.equal(draw(forest.get('w1')), 'a(b@w2)')
  assert.equal(draw(forest.get('w2')), 'b(a@w1)')
})

test('pinned: a parent keeps its children, a child stays a row of its own', () => {
  const pin = { pinned: true }
  assert.equal(one([row('p', pin), row('a'), row('x')], { a: 'p' }), 'p(a) x')
  const [a, p] = build([scope('w1', [row('a', { ...pin, state: 'warning', pending: 'approval' }), row('p'), row('b'), row('g')])],
    { a: 'p', b: 'p', g: 'a' }).get('w1')
  assert.equal(draw([a, p]), 'a^p(g) p(b)')
  assert.equal(p.below, 1, 'not in the number of its parent')
  assert.equal(p.kidState, null, 'nor in its dot')
  assert.equal(p.kidActive, false)
  assert.equal(one([row('a', pin), row('p', pin)], { a: 'p' }), 'a^p p')
})

test('pinned: a child in another workspace keeps its second row and counts there', () => {
  const forest = build([scope('w1', [row('p')]), scope('w2', [row('a', { pinned: true, state: 'done' })])], { a: 'p' })
  assert.equal(draw(forest.get('w1')), 'p(a@w2)')
  assert.equal(draw(forest.get('w2')), 'a')
  assert.equal(forest.get('w1')[0].below, 1)
  assert.equal(forest.get('w1')[0].kidState, 'done')
})

test('a flat scope neither nests nor takes second rows', () => {
  const forest = build([scope('w1', [row('p'), row('k')], true), scope('w2', [row('a')])], { a: 'p', k: 'p' })
  assert.equal(draw(forest.get('w1')), 'p k')
  assert.equal(draw(forest.get('w2')), 'a^p')
})

test('a collapsed parent knows the number, the strongest status and any activity below', () => {
  const [p] = build([scope('w1', [row('p'), row('a', { state: 'done', completed: true }), row('b'), row('c', { state: 'warning' }), row('d', { state: 'ongoing' })])],
    { a: 'p', b: 'p', c: 'b', d: 'c' }).get('w1')
  assert.equal(p.below, 4)
  assert.equal(p.kidState, 'warning')
  assert.equal(p.kidActive, true)
  const idle = (currentId) => build([scope('w1', [row('p'), row('b'), row('c')])], { b: 'p', c: 'b' }, { currentId }).get('w1')[0].kidActive
  assert.equal(idle(undefined), false)
  assert.equal(idle('c'), true, 'the open session counts as activity')
  const busy = (more) => build([scope('w1', [row('p'), row('b'), row('c', more)])], { b: 'p', c: 'b' }).get('w1')[0].kidActive
  for (const more of [{ running: true }, { subagents: 1 }, { pending: 'question' }, { completed: true }]) assert.equal(busy(more), true, JSON.stringify(more))
  assert.equal(busy({ subagents: 0 }), false)
})

test('a parent knows whether the open session is below, on every level', () => {
  const at = (currentId) => {
    const [p] = build([scope('w1', [row('p'), row('b'), row('c', { running: true })])], { b: 'p', c: 'b' }, { currentId }).get('w1')
    return [p.kidCurrent, p.kids[0].kidCurrent]
  }
  assert.deepEqual(at('c'), [true, true])
  assert.deepEqual(at('b'), [true, false])
  assert.deepEqual(at('p'), [false, false])
  assert.deepEqual(at(undefined), [false, false])
  const [p] = build([scope('w1', [row('p')]), scope('w2', [row('a')])], { a: 'p' }, { currentId: 'a' }).get('w1')
  assert.equal(p.kidCurrent, true, 'a second row is the same session')
})

test('random damaged data never loses or doubles a session', () => {
  let seed = 7
  const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n }
  for (let round = 0; round < 300; round++) {
    const count = 1 + next(14)
    const ids = Array.from({ length: count }, (_, i) => 's' + i)
    const scopes = ['w1', 'w2', null].map((id) => scope(id, [], next(6) === 0))
    for (const id of ids) scopes[next(3)].rows.push(row(id, { pinned: next(5) === 0 }))
    const edges = {}
    for (const id of ids) if (next(4) > 0) edges[id] = 's' + next(count + 2)
    build(scopes, edges)
  }
})
