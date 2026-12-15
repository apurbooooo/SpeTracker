import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['src/features/speech/speechProvider.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const speech = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
const { TranscriptAdapter, FakeSpeechProvider, detectSpeechSupport } = speech

test('adapter emits stable segment IDs and monotonic revisions', () => {
  const adapter = new TranscriptAdapter('session-1')
  const first = adapter.adapt({ runId: 'test-run', resultIndex: 0, text: 'hello', kind: 'interim', confidence: 0.7 })
  assert.equal(first.segmentId, 'browser-test-run-result-0')
  assert.equal(first.revision, 0)
  assert.equal(first.receiveSequence, 0)
  assert.equal(adapter.adapt({ runId: 'test-run', resultIndex: 0, text: 'hello', kind: 'interim' }), null)
  const correction = adapter.adapt({ runId: 'test-run', resultIndex: 0, text: 'hello world', kind: 'interim' })
  assert.equal(correction.segmentId, first.segmentId)
  assert.equal(correction.revision, 1)
  assert.equal(correction.receiveSequence, 1)
  const final = adapter.adapt({ runId: 'test-run', resultIndex: 0, text: 'hello world', kind: 'final' })
  assert.equal(final.revision, 2)
  assert.equal(final.kind, 'final')
})

test('adapter ignores empty results and duplicate finals', () => {
  const adapter = new TranscriptAdapter('session-2')
  assert.equal(adapter.adapt({ runId: 'test-run', resultIndex: 0, text: '  ', kind: 'interim' }), null)
  assert.ok(adapter.adapt({ runId: 'test-run', resultIndex: 0, text: 'done', kind: 'final' }))
  assert.equal(adapter.adapt({ runId: 'test-run', resultIndex: 0, text: 'done', kind: 'final' }), null)
})

test('support detection is truthful when the API is absent and conditional when exposed', () => {
  const unsupported = detectSpeechSupport({})
  assert.equal(unsupported.supported, false)
  assert.equal(unsupported.processingLocality, 'unknown')
  assert.match(unsupported.reason, /does not expose/i)
  const supported = detectSpeechSupport({ SpeechRecognition: class {} })
  assert.equal(supported.supported, true)
  assert.equal(supported.processingLocality, 'conditional')
})

test('fake provider only emits while explicitly started', async () => {
  const provider = new FakeSpeechProvider()
  const events = []
  provider.emit({ runId: 'fake-run', resultIndex: 0, text: 'ignored', kind: 'final' })
  await provider.start({ onResult: (event) => events.push(event) })
  provider.emit({ runId: 'fake-run', resultIndex: 0, text: 'heard', kind: 'final' })
  assert.equal(events.length, 1)
  provider.stop()
  provider.emit({ runId: 'fake-run', resultIndex: 1, text: 'ignored after stop', kind: 'final' })
  assert.equal(events.length, 1)
})

test('adapter strips non-finite numeric metadata and preserves contiguous receive sequences', () => {
  const adapter = new TranscriptAdapter('session-1')
  const raw = { runId: 'run', kind: 'final', text: 'hello' }
  assert.equal(adapter.adapt({ ...raw, resultIndex: NaN, confidence: 1 }), null)
  for (const [index, confidence] of [NaN, Infinity, -Infinity].entries()) {
    const accepted = adapter.adapt({ ...raw, resultIndex: index, confidence, providerTimestampMs: confidence })
    assert.equal(accepted.receiveSequence, index)
    assert.equal(accepted.recognitionConfidence, undefined)
    assert.equal(accepted.providerTimestampMs, undefined)
    assert.equal(accepted.text, raw.text)
  }
})
