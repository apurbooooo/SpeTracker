import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { TranscriptLifecycle, validateTranscriptEvent } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

const event = (overrides = {}) => ({ sessionId: 'session-1', segmentId: 'segment-1', revision: 0, kind: 'interim', text: 'hello', ...overrides })

 test('validates the provider-neutral event schema and preserves metadata', () => {
  const value = validateTranscriptEvent(event({ language: 'bn-BD', provider: 'fixture', providerTimestampMs: 12, receiveSequence: 4, recognitionConfidence: 0.8 }))
  assert.equal(value.text, 'hello')
  assert.equal(value.language, 'bn-BD')
  assert.equal(value.receiveSequence, 4)
  assert.ok(Object.isFrozen(value))
  assert.throws(() => validateTranscriptEvent({}), /sessionId is required/)
  assert.throws(() => validateTranscriptEvent(event({ recognitionConfidence: 2 })), /between 0 and 1/)
})

test('replaces interim revisions, seals finals, and rejects stale or duplicate events', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  assert.equal(lifecycle.ingest(event()).accepted, true)
  assert.equal(lifecycle.ingest(event({ revision: 1, text: 'hello there' })).snapshot.segments[0].text, 'hello there')
  const final = lifecycle.ingest(event({ revision: 2, kind: 'final', text: 'hello there' }))
  assert.equal(final.snapshot.sealedSegmentIds[0], 'segment-1')
  assert.equal(lifecycle.ingest(event({ revision: 3, kind: 'interim', text: 'late' })).reason, 'sealed-segment')
  assert.equal(lifecycle.ingest(event({ revision: 2, kind: 'final', text: 'hello there' })).reason, 'duplicate-event')
  assert.equal(lifecycle.ingest(event({ revision: 1, kind: 'interim', text: 'old' })).reason, 'stale-revision')
})

test('retracts only an interim segment and never a finalized segment', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  lifecycle.ingest(event())
  const removed = lifecycle.ingest(event({ revision: 1, kind: 'retract', text: '' }))
  assert.equal(removed.accepted, true)
  assert.equal(removed.snapshot.segments.length, 0)
  assert.equal(lifecycle.ingest(event({ segmentId: 'segment-2', kind: 'final' })).accepted, true)
  assert.equal(lifecycle.ingest(event({ segmentId: 'segment-2', revision: 1, kind: 'retract', text: '' })).reason, 'sealed-segment')
  assert.throws(() => validateTranscriptEvent(event({ kind: 'retract', text: 'still here' })), /retraction text/)
})

test('buffers out-of-order events and exposes explicit sequence gaps', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  const buffered = lifecycle.ingest(event({ segmentId: 's2', receiveSequence: 2, text: 'third' }))
  assert.deepEqual(buffered.sequenceGap, [0, 1])
  const first = lifecycle.ingest(event({ segmentId: 's0', receiveSequence: 0, text: 'first' }))
  assert.deepEqual(first.emitted.map((item) => item.text), ['first'])
  assert.deepEqual(first.sequenceGap, [1, 1])
  const drained = lifecycle.ingest(event({ segmentId: 's1', receiveSequence: 1, text: 'second' }))
  assert.deepEqual(drained.emitted.map((item) => item.text), ['second', 'third'])
  assert.equal(drained.snapshot.expectedReceiveSequence, 3)

  const recover = new TranscriptLifecycle('session-1')
  recover.ingest(event({ segmentId: 's2', receiveSequence: 2, text: 'third' }))
  const recovered = recover.recoverSequenceGap()
  assert.deepEqual(recovered.emitted.map((item) => item.text), ['third'])
  assert.equal(recovered.snapshot.expectedReceiveSequence, 3)
})

test('rejects wrong sessions and resets all lifecycle state', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  assert.equal(lifecycle.ingest(event({ sessionId: 'other' })).reason, 'session-mismatch')
  lifecycle.ingest(event({ kind: 'final' }))
  const snapshot = lifecycle.reset()
  assert.deepEqual(snapshot.segments, [])
  assert.deepEqual(snapshot.sealedSegmentIds, [])
  assert.equal(snapshot.expectedReceiveSequence, 0)
})

test('revalidates buffered revisions against the latest applied segment state', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  lifecycle.ingest(event({ segmentId: 's1', revision: 2, text: 'revision two', receiveSequence: 2 }))
  lifecycle.ingest(event({ segmentId: 's1', revision: 0, text: 'revision zero', receiveSequence: 0 }))
  const drained = lifecycle.ingest(event({ segmentId: 's0', receiveSequence: 1, text: 'bridge' }))
  assert.deepEqual(drained.emitted.map((item) => item.text), ['bridge', 'revision two'])
  assert.equal(drained.rejectedBuffered.length, 0)

  const stale = lifecycle.ingest(event({ segmentId: 's1', revision: 1, text: 'revision one', receiveSequence: 3 }))
  assert.equal(stale.accepted, false)
  assert.equal(stale.reason, 'stale-revision')
  assert.equal(lifecycle.snapshot().segments.find((item) => item.segmentId === 's1').text, 'revision two')
})

test('rejects buffered interim events after a final event seals the segment', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  lifecycle.ingest(event({ segmentId: 's1', kind: 'final', text: 'final', receiveSequence: 2 }))
  lifecycle.ingest(event({ segmentId: 's1', kind: 'interim', revision: 1, text: 'late interim', receiveSequence: 3 }))
  const first = lifecycle.ingest(event({ segmentId: 's0', receiveSequence: 0, text: 'first' }))
  assert.deepEqual(first.emitted.map((item) => item.text), ['first'])
  const drained = lifecycle.ingest(event({ segmentId: 's2', receiveSequence: 1, text: 'second' }))
  assert.deepEqual(drained.emitted.map((item) => item.text), ['second', 'final'])
  assert.deepEqual(drained.rejectedBuffered.map((item) => item.reason), ['sealed-segment'])
  assert.equal(lifecycle.snapshot().segments.find((item) => item.segmentId === 's1').kind, 'final')
})

test('preserves the first buffered event when receive sequences collide', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  lifecycle.ingest(event({ segmentId: 'first', receiveSequence: 2, text: 'first buffered' }))
  const collision = lifecycle.ingest(event({ segmentId: 'second', receiveSequence: 2, text: 'conflicting buffered' }))
  assert.equal(collision.accepted, false)
  assert.equal(collision.reason, 'sequence-collision')
  lifecycle.ingest(event({ segmentId: 's0', receiveSequence: 0, text: 'zero' }))
  const drained = lifecycle.ingest(event({ segmentId: 's1', receiveSequence: 1, text: 'one' }))
  assert.deepEqual(drained.emitted.map((item) => item.text), ['one', 'first buffered'])
  assert.equal(lifecycle.snapshot().segments.some((item) => item.text === 'conflicting buffered'), false)
})

test('advances past rejected sequenced events and continues the stream', () => {
  const stale = new TranscriptLifecycle('session-1')
  stale.ingest(event({ revision: 2, text: 'newer' }))
  const staleUpdate = stale.ingest(event({ revision: 1, text: 'older', receiveSequence: 0 }))
  assert.equal(staleUpdate.reason, 'stale-revision')
  assert.deepEqual(staleUpdate.rejectedBuffered.map((item) => item.reason), ['stale-revision'])
  assert.equal(staleUpdate.snapshot.expectedReceiveSequence, 1)
  assert.deepEqual(stale.ingest(event({ segmentId: 'next', receiveSequence: 1, text: 'continues' })).emitted.map((item) => item.text), ['continues'])

  const sealed = new TranscriptLifecycle('session-1')
  sealed.ingest(event({ kind: 'final', text: 'sealed', receiveSequence: 0 }))
  const sealedUpdate = sealed.ingest(event({ kind: 'interim', revision: 1, text: 'late', receiveSequence: 1 }))
  assert.equal(sealedUpdate.reason, 'sealed-segment')
  assert.deepEqual(sealedUpdate.rejectedBuffered.map((item) => item.reason), ['sealed-segment'])
  assert.equal(sealedUpdate.snapshot.expectedReceiveSequence, 2)
  assert.deepEqual(sealed.ingest(event({ segmentId: 'next', receiveSequence: 2, text: 'continues' })).emitted.map((item) => item.text), ['continues'])
})

test('handles duplicate and conflicting events at the expected sequence without gaps', () => {
  const duplicate = new TranscriptLifecycle('session-1')
  duplicate.ingest(event({ receiveSequence: 0, text: 'first' }))
  assert.equal(duplicate.ingest(event({ receiveSequence: 0, text: 'first' })).reason, 'duplicate-event')
  assert.deepEqual(duplicate.ingest(event({ segmentId: 'next', receiveSequence: 1, text: 'second' })).emitted.map((item) => item.text), ['second'])

  const conflict = new TranscriptLifecycle('session-1')
  conflict.ingest(event({ text: 'original' }))
  const rejected = conflict.ingest(event({ text: 'different', receiveSequence: 0 }))
  assert.equal(rejected.reason, 'revision-conflict')
  assert.equal(rejected.snapshot.expectedReceiveSequence, 1)
  assert.deepEqual(conflict.ingest(event({ segmentId: 'next', receiveSequence: 1, text: 'second' })).emitted.map((item) => item.text), ['second'])
})

test('defines same-revision transitions without allowing conflicting content', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  assert.equal(lifecycle.ingest(event({ text: 'same' })).accepted, true)
  assert.equal(lifecycle.ingest(event({ kind: 'final', text: 'same' })).accepted, true)
  assert.equal(lifecycle.ingest(event({ revision: 0, kind: 'interim', text: 'different' })).reason, 'sealed-segment')

  const conflict = new TranscriptLifecycle('session-1')
  conflict.ingest(event({ text: 'first' }))
  assert.equal(conflict.ingest(event({ text: 'other' })).reason, 'revision-conflict')
})

test('freezes lifecycle arrays, tuples, events, and rejection diagnostics', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  const buffered = lifecycle.ingest(event({ segmentId: 'buffered', receiveSequence: 2, text: 'buffered' }))
  assert.ok(Object.isFrozen(buffered.sequenceGap))
  assert.ok(Object.isFrozen(buffered.emitted))
  assert.ok(Object.isFrozen(buffered.rejectedBuffered))
  assert.throws(() => { buffered.sequenceGap[0] = 99 })
  assert.throws(() => { buffered.emitted.push(event()) })

  lifecycle.ingest(event({ segmentId: 's0', receiveSequence: 0, text: 'zero' }))
  const drained = lifecycle.ingest(event({ segmentId: 's1', receiveSequence: 1, text: 'one' }))
  assert.ok(Object.isFrozen(drained.emitted))
  assert.ok(Object.isFrozen(drained.snapshot.segments))
  assert.ok(Object.isFrozen(drained.snapshot.segments[0]))
  assert.throws(() => { drained.emitted[0].text = 'mutated' })
  assert.throws(() => { drained.snapshot.segments.push(event()) })

  const sealed = new TranscriptLifecycle('session-1')
  sealed.ingest(event({ segmentId: 'sealed', kind: 'final', receiveSequence: 2, text: 'final' }))
  sealed.ingest(event({ segmentId: 'sealed', revision: 1, kind: 'interim', receiveSequence: 3, text: 'late' }))
  sealed.ingest(event({ segmentId: 's0', receiveSequence: 0, text: 'zero' }))
  const rejection = sealed.ingest(event({ segmentId: 's1', receiveSequence: 1, text: 'one' }))
  assert.ok(Object.isFrozen(rejection.rejectedBuffered))
  assert.ok(Object.isFrozen(rejection.rejectedBuffered[0]))
  assert.throws(() => { rejection.rejectedBuffered[0].reason = 'stale-revision' })
})

test('validates unsafe sequences and strips non-finite confidence without dropping the transcript', () => {
  for (const receiveSequence of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateTranscriptEvent(event({ receiveSequence })), /safe integer/)
  }
  for (const recognitionConfidence of [NaN, Infinity, -Infinity]) {
    const sanitized = validateTranscriptEvent(event({ recognitionConfidence }))
    assert.equal(sanitized.recognitionConfidence, undefined)
    assert.equal(sanitized.text, 'hello')
  }
})

test('duplicates at a different expected sequence consume the envelope without re-emitting', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  const first = event({ receiveSequence: 0 })
  lifecycle.ingest(first)
  lifecycle.ingest(event({ segmentId: 'third', receiveSequence: 2 }))
  const duplicate = lifecycle.ingest({ ...first, receiveSequence: 1 })
  assert.equal(duplicate.reason, 'duplicate-event')
  assert.deepEqual(duplicate.emitted.map((item) => item.segmentId), ['third'])
  assert.equal(duplicate.snapshot.expectedReceiveSequence, 3)
})

test('pending sequence capacity recovers the oldest gap and keeps buffered evidence', () => {
  const lifecycle = new TranscriptLifecycle('session-1')
  for (let sequence = 2; sequence < 33; sequence += 1) {
    const buffered = lifecycle.ingest(event({ segmentId: `s-${sequence}`, receiveSequence: sequence }))
    assert.ok(buffered.bufferedCount <= 31)
  }
  const recovered = lifecycle.ingest(event({ segmentId: 'last', receiveSequence: 33 }))
  assert.deepEqual(recovered.recoveredSequenceGap, [0, 1])
  assert.deepEqual(recovered.emitted.map((item) => item.receiveSequence), Array.from({ length: 32 }, (_, index) => index + 2))
  assert.equal(recovered.bufferedCount, 0)
})
