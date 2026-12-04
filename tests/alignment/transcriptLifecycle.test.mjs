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
