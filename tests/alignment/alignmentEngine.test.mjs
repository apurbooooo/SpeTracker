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

test('commits without false ambiguity when skipping a word or an entire sentence between segments', () => {
  const script = 'Good morning everyone. Today we will skip this whole middle sentence here. Now we continue clearly.'
  const engine = engineFor(script)
  let state = engine.ingest(event('Good morning everyone', { segmentId: 's1' }))
  assert.equal(state.committedCursor, 3)

  state = engine.ingest(event('Now we continue clearly', { segmentId: 's2' }))
  assert.equal(state.diagnostics.ambiguous, false)
  assert.equal(state.committedCursor, 16)
  assert.equal(state.confirmedSkips.length, 9)
  assert.equal(state.status, 'tracking')
})

test('handles stuttering, repeated words, sentence restarts, and extra speech without losing place', () => {
  const engine = engineFor('Welcome to our annual product review today')
  let state = engine.ingest(event('Wel welcome to to um uh our annual', { segmentId: 's1' }))
  assert.equal(state.committedCursor, 4)
  assert.ok(state.diagnostics.extraSpeechCount >= 3)
  state = engine.ingest(event('our annual product review today off script remark', { segmentId: 's2' }))
  assert.equal(state.committedCursor, 7)
  assert.equal(state.status, 'tracking')
})

test('returns to a previous paragraph beyond 24 tokens and clears future confirmed skips', () => {
  const p1 = 'Alpha bravo charlie delta echo foxtrot.'
  const p2 = Array.from({ length: 30 }, (_, index) => `middle${index}`).join(' ') + '.'
  const p3 = 'Oscar papa quebec romeo.'
  const engine = engineFor(`${p1} ${p2} ${p3}`)
  engine.ingest(event('Alpha bravo charlie', { segmentId: 's1' }))
  const skipped = engine.ingest(event('Oscar papa quebec romeo', { segmentId: 's2' }))
  assert.equal(skipped.committedCursor, 40)
  assert.ok(skipped.confirmedSkips.length > 0)

  const resynced = engine.ingest(event('Alpha bravo charlie delta echo', { segmentId: 's3' }))
  assert.equal(resynced.status, 'resyncing')
  assert.equal(resynced.committedCursor, 5)
  assert.deepEqual(resynced.confirmedSkips, [])
})

test('degrading interim confidence does not retain stale tentative forward cursor', () => {
  const engine = engineFor('one two three four five six')
  let state = engine.ingest(event('one two three four', { kind: 'interim', segmentId: 's1', revision: 0 }))
  assert.equal(state.tentativeCursor, 4)
  state = engine.ingest(event('unrelated noise', { kind: 'interim', segmentId: 's1', revision: 1, recognitionConfidence: 0.1 }))
  assert.equal(state.tentativeCursor, 0)
  assert.equal(state.status, 'low-confidence')
})

test('recovers cleanly from out-of-order and invalid transcript events without getting stuck', () => {
  const engine = engineFor('one two three four five')
  let state = engine.ingest({ bad: true })
  assert.equal(state.status, 'low-confidence')
  state = engine.ingest(event('three four', { segmentId: 's2', receiveSequence: 1 }))
  assert.equal(state.committedCursor, 0)
  state = engine.ingest(event('one two', { segmentId: 's1', receiveSequence: 0 }))
  assert.equal(state.committedCursor, 4)
  assert.equal(state.status, 'tracking')
})

test('tracks a long 2000-token script sequentially', () => {
  const tokens = Array.from({ length: 2000 }, (_, index) => `tok${index}`)
  const engine = engineFor(tokens.join(' '))
  for (let start = 0; start < tokens.length; start += 10) {
    const phrase = tokens.slice(start, start + 10).join(' ')
    engine.ingest(event(phrase, { segmentId: `seg-${start}`, receiveSequence: start / 10 }))
  }
  assert.equal(engine.currentState.committedCursor, 2000)
})

test('advances across skipped words between consecutive transcript events without false ambiguity', () => {
  const engine = engineFor('one two three four five six')
  let state = engine.ingest(event('one', { segmentId: 's1' }))
  assert.equal(state.committedCursor, 1)
  state = engine.ingest(event('three four', { segmentId: 's2' }))
  assert.equal(state.diagnostics.ambiguous, false)
  assert.equal(state.committedCursor, 4)
  assert.deepEqual(state.confirmedSkips, [1])
  state = engine.ingest(event('six', { segmentId: 's3' }))
  assert.equal(state.diagnostics.ambiguous, false)
  assert.equal(state.committedCursor, 6)
  assert.deepEqual(state.confirmedSkips, [1, 4])
})

test('backward resynchronization prunes future skips while preserving unrelated earlier skips', () => {
  const engine = engineFor('alpha bravo charlie delta echo foxtrot golf hotel')
  engine.ingest(event('alpha', { segmentId: 's1' }))
  engine.ingest(event('charlie delta', { segmentId: 's2' }))
  const skippedBoth = engine.ingest(event('foxtrot golf', { segmentId: 's3' }))
  assert.equal(skippedBoth.committedCursor, 7)
  assert.deepEqual(skippedBoth.confirmedSkips, [1, 4])

  const resynced = engine.ingest(event('charlie delta', { segmentId: 's4' }))
  assert.equal(resynced.status, 'resyncing')
  assert.equal(resynced.committedCursor, 4)
  assert.deepEqual(resynced.confirmedSkips, [1])
})

test('does not commit when identical phrases exist in equidistant sections', () => {
  const engine = engineFor('we begin now and pause here then we begin now with closing')
  engine.ingest(event('we begin now and', { segmentId: 's1' }))
  const state = engine.ingest(event('we begin now', { segmentId: 's2' }))
  assert.equal(state.diagnostics.ambiguous, true)
  assert.equal(state.status, 'low-confidence')
  assert.equal(state.committedCursor, 4)
})
