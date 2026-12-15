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
  const p3 = 'Oscar papa quebec romeo sierra tango.'
  const engine = engineFor(`${p1} ${p2} ${p3}`)
  engine.ingest(event('Alpha bravo charlie', { segmentId: 's1' }))
  const pending = engine.ingest(event('Oscar papa quebec romeo', { segmentId: 's2' }))
  assert.equal(pending.committedCursor, 3)
  assert.equal(pending.tentativeCursor, 40)
  assert.deepEqual(pending.confirmedSkips, [])
  const skipped = engine.ingest(event('sierra tango', { segmentId: 's3' }))
  assert.equal(skipped.committedCursor, 42)
  assert.deepEqual(skipped.confirmedSkips, Array.from({ length: 33 }, (_, index) => index + 3))

  const resynced = engine.ingest(event('Alpha bravo charlie delta echo', { segmentId: 's4' }))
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

const scriptWords = (length) => Array.from({ length }, (_, index) => `word${index}`)
const final = (engine, words, segmentId = 'long', metadata = {}) =>
  engine.ingest(event(words.join(' '), { segmentId, ...metadata }))

for (const length of [65, 100, 200, 400]) {
  test(`commits an exact final segment of ${length} words`, () => {
    const words = scriptWords(length + 15)
    const engine = engineFor(words.join(' '))
    const state = final(engine, words.slice(0, length))
    assert.equal(state.committedCursor, length)
    assert.equal(state.tentativeCursor, length)
    assert.equal(state.alignmentConfidence, 1)
    assert.deepEqual(state.confirmedSkips, [])
    assert.equal(state.lastMatch.evidence.length, length)
  })
}

test('matches repeated script words across long segments and retains skips exactly across chunk seams', () => {
  const words = scriptWords(140)
  for (const index of [6, 9, 31, 34, 65, 68, 85, 100]) words[index] = 'again'
  const missing = [4, 32, 33, 67, 89]
  const engine = engineFor(words.join(' '))
  const state = final(engine, words.slice(0, 110).filter((_, index) => !missing.includes(index)))
  assert.equal(state.committedCursor, 110)
  assert.deepEqual(state.confirmedSkips, missing)
  assert.equal(state.lastMatch.ambiguous, false)
})

test('an ambiguous later chunk leaves the committed cursor and skip list unchanged', () => {
  const words = [...scriptWords(69), ...Array(35).fill('repeat'), 'finish']
  const engine = engineFor(words.join(' '))
  final(engine, [words[0], words[2]], 'opening')
  const ambiguous = final(engine, words.slice(3, 103), 'ambiguous')
  assert.equal(ambiguous.diagnostics.ambiguous, true)
  assert.equal(ambiguous.committedCursor, 3)
  assert.equal(ambiguous.tentativeCursor, 3)
  assert.deepEqual(ambiguous.confirmedSkips, [1])
  assert.equal(final(engine, words.slice(3, 69), 'corrected').committedCursor, 69)
})

test('a long final replaces a revised and retracted interim from its original position', () => {
  const words = scriptWords(180)
  const engine = engineFor(words.join(' '))
  assert.equal(final(engine, words.slice(0, 80), 'live', { kind: 'interim' }).tentativeCursor, 80)
  assert.equal(final(engine, words.slice(0, 66), 'live', { kind: 'interim', revision: 1 }).tentativeCursor, 66)
  assert.equal(final(engine, [], 'live', { kind: 'retract', revision: 2 }).tentativeCursor, 0)
  const finalized = final(engine, words.slice(0, 135), 'live', { revision: 3 })
  assert.equal(finalized.committedCursor, 135)
  assert.equal(finalized.tentativeCursor, 135)
  assert.deepEqual(finalized.confirmedSkips, [])
})

test('consecutive long finals advance exactly from previously committed offsets', () => {
  const words = scriptWords(800)
  const engine = engineFor(words.join(' '))
  for (const [start, end] of [[0, 100], [100, 300], [300, 700], [700, 765]]) {
    const state = final(engine, words.slice(start, end), `seg-${start}`)
    assert.equal(state.committedCursor, end)
    assert.deepEqual(state.confirmedSkips, [])
    assert.equal(state.lastMatch.evidence[0].scriptTokenIndex, start)
    assert.equal(state.lastMatch.evidence.at(-1).scriptTokenIndex, end - 1)
  }
})

for (const length of [1, 2, 3]) {
  test(`a distant ${length}-word exact match cannot confirm a large jump by itself`, () => {
    const words = scriptWords(90)
    words[41] = 'the'
    const engine = engineFor(words.join(' '))
    const state = final(engine, words.slice(41, 41 + length))
    assert.equal(state.committedCursor, 0)
    assert.equal(state.tentativeCursor, length === 3 ? 44 : 0)
    assert.deepEqual(state.confirmedSkips, [])
    if (length === 3) assert.deepEqual(state.pendingSkips, Array.from({ length: 41 }, (_, index) => index))
    else assert.deepEqual(state.pendingSkips, [])
  })
}

test('corroborates a large jump with an independent contiguous final and confirms the exact skips', () => {
  const words = scriptWords(90)
  const engine = engineFor(words.join(' '))
  final(engine, words.slice(0, 2), 'opening')
  const pending = final(engine, words.slice(40, 43), 'jump')
  assert.equal(pending.committedCursor, 2)
  assert.equal(pending.tentativeCursor, 43)
  assert.deepEqual(pending.confirmedSkips, [])
  const interim = final(engine, words.slice(43, 45), 'following', { kind: 'interim' })
  assert.equal(interim.committedCursor, 2)
  assert.deepEqual(interim.confirmedSkips, [])
  const accepted = final(engine, words.slice(43, 45), 'following', { revision: 1 })
  assert.equal(accepted.committedCursor, 45)
  assert.deepEqual(accepted.confirmedSkips, Array.from({ length: 38 }, (_, index) => index + 2))
})

test('requires four consecutive exact matches when a jump exceeds 48 tokens', () => {
  const words = scriptWords(90)
  const engine = engineFor(words.join(' '))
  assert.equal(final(engine, words.slice(50, 53), 'three').tentativeCursor, 0)
  assert.equal(final(engine, words.slice(50, 54), 'four').tentativeCursor, 54)
  assert.deepEqual(engine.currentState.confirmedSkips, [])
  assert.equal(final(engine, words.slice(54, 56), 'next').committedCursor, 56)
  assert.deepEqual(engine.currentState.confirmedSkips, Array.from({ length: 50 }, (_, index) => index))
})

test('rejects a repeated distant phrase and preserves a subsequent legitimate small skip', () => {
  const words = scriptWords(90)
  words.splice(40, 4, 'go', 'go', 'go', 'go')
  const engine = engineFor(words.join(' '))
  const repeated = final(engine, ['go', 'go', 'go'], 'repeat')
  assert.equal(repeated.diagnostics.ambiguous, true)
  assert.equal(repeated.committedCursor, 0)
  assert.deepEqual(repeated.confirmedSkips, [])
  const local = final(engine, words.slice(2, 4), 'local')
  assert.equal(local.committedCursor, 4)
  assert.deepEqual(local.confirmedSkips, [0, 1])
})

test('a matching continuation near the committed cursor does not corroborate a distant jump', () => {
  const words = scriptWords(90)
  words.splice(43, 2, words[1], words[2])
  const engine = engineFor(words.join(' '))
  assert.equal(final(engine, words.slice(40, 43), 'jump').tentativeCursor, 43)
  const state = final(engine, words.slice(1, 3), 'local-follows')
  assert.equal(state.committedCursor, 3)
  assert.deepEqual(state.confirmedSkips, [0])
})

test('waits for the missing sequence and applies a delayed arrival in order before timeout', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const engine = engineFor('one two three four five')
  const later = event('three four', { segmentId: 'later', receiveSequence: 1 })
  const buffered = engine.ingest(later)
  assert.deepEqual(buffered.diagnostics.sequenceGap, [0, 0])
  assert.equal(buffered.committedCursor, 0)
  assert.equal(engine.ingest(later).committedCursor, 0)
  t.mock.timers.tick(499)
  const state = engine.ingest(event('one two', { segmentId: 'first', receiveSequence: 0 }))
  assert.equal(state.committedCursor, 4)
  assert.deepEqual(state.confirmedSkips, [])
  assert.equal(state.diagnostics.sequenceGap, null)
  assert.equal(state.diagnostics.recoveredSequenceGap, null)
  t.mock.timers.tick(500)
  assert.equal(engine.currentState, state)
})

test('times out a sequence gap, keeps evidence in order, and leaves missing words unconfirmed', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const recoveries = []
  const engine = engineFor('one two three four five six seven eight', { onSequenceRecovery: (state) => recoveries.push(state) })
  const invalid = engine.ingest(event('one two', { receiveSequence: Infinity }))
  assert.match(invalid.diagnostics.message, /invalid-event/)
  engine.ingest(event('five six', { segmentId: 'third', receiveSequence: 2 }))
  engine.ingest(event('three four', { segmentId: 'second', receiveSequence: 1 }))
  assert.deepEqual(engine.currentState.diagnostics.sequenceGap, [0, 0])
  t.mock.timers.tick(500)
  const state = engine.currentState
  assert.equal(recoveries.length, 1)
  assert.equal(recoveries[0], state)
  assert.equal(state.committedCursor, 6)
  assert.deepEqual(state.confirmedSkips, [])
  assert.deepEqual(state.diagnostics.recoveredSequenceGap, [0, 0])
  assert.equal(state.diagnostics.sequenceGap, null)
  assert.deepEqual(engine.lifecycle.snapshot().segments.map((segment) => segment.receiveSequence), [1, 2])
  assert.match(engine.ingest(event('one two', { receiveSequence: 0 })).diagnostics.message, /sequence-regression/)
  assert.deepEqual(engine.currentState.confirmedSkips, [])
  assert.deepEqual(final(engine, ['eight'], 'after-recovery', { receiveSequence: 3 }).confirmedSkips, [6])
})

test('sequence recovery is canceled by alignment reset', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const engine = engineFor('one two three')
  engine.ingest(event('two three', { receiveSequence: 1 }))
  const reset = engine.reset()
  t.mock.timers.tick(1000)
  assert.equal(engine.currentState, reset)
  assert.equal(reset.diagnostics.sequenceGap, null)
  assert.equal(reset.diagnostics.recoveredSequenceGap, null)
})
