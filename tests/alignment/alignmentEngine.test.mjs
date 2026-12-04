import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { AdaptiveAlignmentEngine, prepareScript } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
const event = (text, overrides = {}) => ({ sessionId: 'session-1', segmentId: `segment-${overrides.revision ?? 0}-${overrides.kind ?? 'final'}`, revision: overrides.revision ?? 0, kind: overrides.kind ?? 'final', text, recognitionConfidence: overrides.recognitionConfidence ?? 1, ...overrides })

function engineFor(text, options) {
  return new AdaptiveAlignmentEngine(prepareScript('script-1', 'revision-1', text), 'session-1', options)
}

test('commits high-confidence finals but keeps interim progress tentative', () => {
  const engine = engineFor('one two three four')
  let state = engine.ingest(event('one two', { kind: 'interim', segmentId: 's1' }))
  assert.equal(state.committedCursor, 0)
  assert.equal(state.tentativeCursor, 2)
  state = engine.ingest(event('one two', { kind: 'final', segmentId: 's1', revision: 1 }))
  assert.equal(state.committedCursor, 2)
  assert.equal(state.recognitionConfidence, 1)
  assert.equal(state.alignmentConfidence, 1)
})

test('does not allow a low-confidence result to commit uncertain progress', () => {
  const engine = engineFor('one two three four')
  engine.ingest(event('one two', { segmentId: 's1' }))
  const state = engine.ingest(event('unrelated words', { segmentId: 's2', recognitionConfidence: 0.1 }))
  assert.equal(state.committedCursor, 2)
  assert.equal(state.status, 'low-confidence')
  assert.equal(state.recognitionConfidence, 0.1)
})

test('tracks confirmed skipped tokens and extra speech separately', () => {
  const engine = engineFor('one two three four')
  engine.ingest(event('one', { segmentId: 's1' }))
  const state = engine.ingest(event('one three extra', { segmentId: 's2' }))
  assert.equal(state.committedCursor, 3)
  assert.deepEqual(state.confirmedSkips, [1])
  assert.ok(state.diagnostics.extraSpeechCount >= 1)
})

test('removes a confirmed skip when the skipped token is later spoken', () => {
  const engine = engineFor('one two three four')
  engine.ingest(event('one', { segmentId: 's1' }))
  const skipped = engine.ingest(event('one three', { segmentId: 's2' }))
  assert.deepEqual(skipped.confirmedSkips, [1])
  const recovered = engine.ingest(event('two', { segmentId: 's3' }))
  assert.deepEqual(recovered.confirmedSkips, [])
  assert.equal(recovered.committedCursor, 3)
  assert.equal(recovered.status, 'tracking')
})

test('does not recover a confirmed skip from substitution evidence', () => {
  const engine = engineFor('one two three')
  engine.ingest(event('one', { segmentId: 's1' }))
  const skipped = engine.ingest(event('one three', { segmentId: 's2' }))
  assert.deepEqual(skipped.confirmedSkips, [1])
  const substitution = engine.ingest(event('too', { segmentId: 's3' }))
  assert.deepEqual(substitution.confirmedSkips, [1])
  assert.equal(substitution.committedCursor, 3)
})

test('does not recover skips or commit an ambiguous repeated-word final', () => {
  const engine = engineFor('one go go four')
  engine.ingest(event('one', { segmentId: 's1' }))
  const skipped = engine.ingest(event('one four', { segmentId: 's2' }))
  assert.deepEqual(skipped.confirmedSkips, [1, 2])
  const ambiguous = engine.ingest(event('go', { segmentId: 's3' }))
  assert.equal(ambiguous.diagnostics.ambiguous, true)
  assert.deepEqual(ambiguous.confirmedSkips, [1, 2])
  assert.equal(ambiguous.committedCursor, 4)
  assert.equal(ambiguous.status, 'low-confidence')
})

test('ignores interim cursor reversal but permits strong final backward resynchronization', () => {
  const engine = engineFor('one two three four')
  engine.ingest(event('one two three four', { segmentId: 's1' }))
  const interim = engine.ingest(event('one', { kind: 'interim', segmentId: 's2' }))
  assert.equal(interim.committedCursor, 4)
  assert.equal(interim.tentativeCursor, 4)
  assert.equal(interim.diagnostics.ignoredInterimReversal, true)
  const final = engine.ingest(event('one', { kind: 'final', segmentId: 's2', revision: 1 }))
  assert.equal(final.committedCursor, 1)
  assert.equal(final.status, 'resyncing')
})

test('reset clears committed and tentative state without touching the script', () => {
  const engine = engineFor('one two')
  engine.ingest(event('one two', { segmentId: 's1' }))
  const state = engine.reset()
  assert.equal(state.committedCursor, 0)
  assert.equal(state.tentativeCursor, 0)
  assert.equal(state.status, 'reset')
  assert.equal(state.scriptId, 'script-1')
  assert.ok(Object.isFrozen(state))
})
