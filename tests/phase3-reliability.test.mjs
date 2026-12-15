import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

async function load(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const alignment = await load('src/features/alignment/index.ts')
const { AdaptiveAlignmentEngine, prepareScript, tokenizeTranscript } = alignment
const event = (text, overrides = {}) => ({ sessionId: 'session-1', segmentId: 'segment-1', revision: overrides.revision ?? 0, kind: overrides.kind ?? 'final', text, recognitionConfidence: 1, ...overrides })
const engineFor = (text) => new AdaptiveAlignmentEngine(prepareScript('script-1', 'revision-1', text), 'session-1')

test('finalized contractions, hyphens, decimals, punctuation, and Bengali use script-compatible tokenization', () => {
  for (const phrase of [
    "don't stop now",
    'state-of-the-art design',
    'pay 3.14 dollars',
    'এটি একটি বাক্য।',
  ]) {
    const engine = engineFor(phrase)
    const state = engine.ingest(event(phrase))
    assert.equal(state.committedCursor, engine.engine?.currentState?.committedCursor ?? prepareScript('x', 'r', phrase).tokens.length)
    assert.equal(state.alignmentConfidence, 1)
  }
})

test('final correction retires obsolete tentative progress from the same segment anchor', () => {
  const engine = engineFor('one two three four')
  assert.equal(engine.ingest(event('one two three four', { kind: 'interim' })).tentativeCursor, 4)
  const corrected = engine.ingest(event('one two', { kind: 'final', revision: 1 }))
  assert.equal(corrected.committedCursor, 2)
  assert.equal(corrected.tentativeCursor, 2)
})

test('distant final correction matches from its original anchor and preserves committed progress', () => {
  const script = Array.from({ length: 100 }, (_, index) => `word${index}`).join(' ')
  const engine = engineFor(script)
  engine.ingest(event('word50 word51 word52', { kind: 'interim' }))
  const corrected = engine.ingest(event('word0 word1 word2', { kind: 'final', revision: 1 }))
  assert.equal(corrected.committedCursor, 3)
  assert.equal(corrected.tentativeCursor, 3)
})

test('multiple interim segments retain valid later evidence after one segment finalizes', () => {
  const engine = engineFor('one two three four five six')
  engine.ingest(event('one two', { kind: 'interim', segmentId: 'a' }))
  engine.ingest(event('three four', { kind: 'interim', segmentId: 'b' }))
  const state = engine.ingest(event('one', { kind: 'final', segmentId: 'a', revision: 1 }))
  assert.equal(state.committedCursor, 1)
  assert.equal(state.tentativeCursor, 4)
})

test('retraction followed by corrected interim uses the original segment anchor', () => {
  const engine = engineFor('one two three four')
  engine.ingest(event('one two three', { kind: 'interim', segmentId: 'a' }))
  engine.ingest(event('', { kind: 'interim', segmentId: 'a', revision: 1 }))
  const corrected = engine.ingest(event('one two', { kind: 'interim', segmentId: 'a', revision: 2 }))
  assert.equal(corrected.committedCursor, 0)
  assert.equal(corrected.tentativeCursor, 2)
})

const speech = await load('src/features/speech/browserSpeechProvider.ts')
const { BrowserSpeechProvider } = speech

class MockRecognition {
  static instances = []
  constructor() { this.active = false; this.aborted = false; this.stopped = false; MockRecognition.instances.push(this) }
  start() { this.active = true; this.onstart?.() }
  stop() { this.stopped = true }
  abort() { this.aborted = true }
  emitEnd() { this.active = false; this.onend?.() }
  emitResult(text) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: text, confidence: 1 } }] }) }
}

function speechTarget() { return { SpeechRecognition: MockRecognition } }

test('provider serializes replacement until delayed old recognizer end and fences stale callbacks', async () => {
  MockRecognition.instances.length = 0
  const provider = new BrowserSpeechProvider(speechTarget())
  const received = []
  await provider.start({ onResult: (event) => received.push(event) })
  const replacement = provider.start({ onResult: (event) => received.push({ replacement: true, ...event }) })
  await Promise.resolve()
  assert.equal(MockRecognition.instances.length, 1)
  MockRecognition.instances[0].emitResult('old')
  MockRecognition.instances[0].emitEnd()
  await replacement
  assert.equal(MockRecognition.instances.length, 2)
  MockRecognition.instances[0].emitResult('late old')
  MockRecognition.instances[1].emitResult('new')
  assert.deepEqual(received.map((event) => event.text), ['new'])
})

test('provider keeps replacement blocked when abort has no confirming end event', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  MockRecognition.instances.length = 0
  const provider = new BrowserSpeechProvider(speechTarget())
  const statuses = []
  const ends = []
  await provider.start({ onResult: () => {}, onStatus: (status) => statuses.push(status), onEnd: () => ends.push('ended') })
  const replacement = provider.start({ onResult: () => {} })
  await Promise.resolve()
  assert.equal(MockRecognition.instances.length, 1)
  assert.equal(MockRecognition.instances[0].aborted, true)
  t.mock.timers.tick(350)
  await Promise.resolve()
  assert.equal(MockRecognition.instances.length, 1)
  assert.equal(statuses.at(-1), 'termination-unconfirmed')
  assert.deepEqual(ends, [])
  MockRecognition.instances[0].emitEnd()
  await replacement
  assert.equal(MockRecognition.instances.length, 2)
  assert.deepEqual(ends, ['ended'])
})

test('successful abort resolves only on native end and repeated abort does not duplicate completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  MockRecognition.instances.length = 0
  const provider = new BrowserSpeechProvider(speechTarget())
  const statuses = []
  let endCount = 0
  await provider.start({ onResult: () => {}, onStatus: (status) => statuses.push(status), onEnd: () => { endCount += 1 } })
  const recognition = MockRecognition.instances[0]
  const first = provider.abort()
  const second = provider.abort()
  assert.equal(recognition.aborted, true)
  t.mock.timers.tick(350)
  assert.equal(statuses.filter((status) => status === 'termination-unconfirmed').length, 1)
  assert.equal(statuses.includes('stopped'), false)
  assert.equal(endCount, 0)
  recognition.emitEnd()
  await Promise.all([first, second])
  assert.equal(statuses.filter((status) => status === 'stopped').length, 1)
  assert.equal(endCount, 1)
})

test('provider reports failed abort and blocks replacement until the old recognizer ends', async () => {
  MockRecognition.instances.length = 0
  class ThrowingRecognition extends MockRecognition {
    stop() { throw new Error('stop exploded') }
    abort() { throw new Error('abort exploded') }
  }
  const provider = new BrowserSpeechProvider({ SpeechRecognition: ThrowingRecognition })
  const errors = []
  const statuses = []
  let endCount = 0
  await provider.start({ onResult: () => {}, onError: (error) => errors.push(error), onStatus: (status) => statuses.push(status), onEnd: () => { endCount += 1 } })
  provider.stop()
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /abort also failed/i)
  await assert.rejects(provider.start({ onResult: () => {} }), /abort also failed/i)
  assert.equal(MockRecognition.instances.length, 1)
  assert.equal(statuses.at(-1), 'termination-unconfirmed')
  assert.equal(statuses.includes('stopped'), false)
  assert.equal(endCount, 0)
  MockRecognition.instances[0].emitEnd()
  assert.equal(endCount, 1)
  await provider.start({ onResult: () => {} })
  assert.equal(MockRecognition.instances.length, 2)
  MockRecognition.instances[1].emitEnd()
})

test('graceful finish preserves a final event delivered before timeout and is idempotent', async () => {
  globalThis.window = { setInterval, clearInterval }
  const { PresentationSessionController } = await load('src/features/presentation/usePresentationSession.ts')
  class DelayedProvider {
    support = { supported: true, constructorName: 'test', reason: null }
    handlers = null
    async start(handlers) { this.handlers = handlers; handlers.onStatus?.('listening') }
    stop() { this.handlers?.onStatus?.('stopping') }
    abort() { this.handlers?.onEnd?.() }
    emitFinal(text) { this.handlers?.onResult({ resultIndex: 0, text, kind: 'final', confidence: 1 }) }
    emitEnd() { this.handlers?.onEnd?.() }
  }
  const provider = new DelayedProvider()
  const controller = new PresentationSessionController('one two three', 'session-1', provider)
  await controller.start()
  const first = controller.finish(100)
  const second = controller.finish(100)
  provider.emitFinal('one two')
  provider.emitEnd()
  const snapshot = await first
  assert.equal(first, second)
  assert.equal(snapshot.alignment.committedCursor, 2)
  assert.equal(snapshot.status, 'stopped')
})

test('graceful finish times out safely when provider never ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.window = { setInterval, clearInterval }
  const { PresentationSessionController } = await load('src/features/presentation/usePresentationSession.ts')
  const provider = { support: { supported: true, constructorName: 'test', reason: null }, async start(handlers) { this.handlers = handlers; handlers.onStatus?.('listening') }, stop() {}, abort() {} }
  const controller = new PresentationSessionController('one two', 'session-timeout', provider)
  await controller.start()
  const pending = controller.finish(20)
  t.mock.timers.tick(20)
  const snapshot = await pending
  assert.equal(snapshot.status, 'stopped')
})

test('configures recognition language, propagates to transcript events, and handles Chromium interim zero confidence', async () => {
  globalThis.window = { setInterval, clearInterval }
  const { PresentationSessionController } = await load('src/features/presentation/usePresentationSession.ts')
  MockRecognition.instances.length = 0
  const provider = new BrowserSpeechProvider(speechTarget(), 'en-US')
  const controller = new PresentationSessionController('one two three four', 'session-lang', provider, 'en-GB')
  await controller.start()
  const rec = MockRecognition.instances[0]
  assert.equal(rec.lang, 'en-GB')
  rec.onstart?.()
  // Chromium often emits confidence: 0 on interim hypotheses.
  rec.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'one two', confidence: 0 } }] })
  assert.equal(controller.snapshot.alignment.tentativeCursor, 2)
  assert.equal(controller.snapshot.alignment.committedCursor, 0)
  assert.equal(controller.engine.lifecycle.snapshot().segments[0].language, 'en-GB')
  // A final result with confidence 0 must still be gated and not commit.
  rec.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'one two', confidence: 0 } }] })
  assert.equal(controller.snapshot.alignment.committedCursor, 0)
  assert.equal(controller.snapshot.alignment.status, 'low-confidence')
  controller.dispose()
})

test('abort cancels a pending serialized start and finish waits for paused recognition to end', async () => {
  globalThis.window = { setInterval, clearInterval }
  const { PresentationSessionController } = await load('src/features/presentation/usePresentationSession.ts')
  MockRecognition.instances.length = 0
  const provider = new BrowserSpeechProvider(speechTarget())
  const start1 = provider.start({ onResult: () => {} })
  await start1
  const start2 = provider.start({ onResult: () => {} })
  const aborting = provider.abort()
  MockRecognition.instances[0].emitEnd()
  await aborting
  await start2
  assert.equal(MockRecognition.instances.length, 1)

  const controller = new PresentationSessionController('one two three', 'session-paused-finish', new BrowserSpeechProvider(speechTarget()))
  await controller.start()
  MockRecognition.instances[1].onstart?.()
  controller.pause()
  assert.equal(controller.snapshot.status, 'paused')
  const finishing = controller.finish()
  assert.equal(controller.snapshot.status, 'stopping')
  MockRecognition.instances[1].emitEnd()
  const finished = await finishing
  assert.equal(finished.status, 'stopped')
  controller.dispose()
})

test('classifies no-speech, network, and language-not-supported browser errors truthfully', async () => {
  MockRecognition.instances.length = 0
  const provider = new BrowserSpeechProvider(speechTarget())
  const errors = []
  for (const [rawError, expectedCode, expectedRecoverable] of [
    ['no-speech', 'no-speech', true],
    ['network', 'network', true],
    ['language-not-supported', 'language-not-supported', false],
  ]) {
    await provider.start({ onResult: () => {}, onError: (error) => errors.push(error) })
    const rec = MockRecognition.instances[MockRecognition.instances.length - 1]
    rec.onerror?.({ error: rawError })
    assert.equal(errors[errors.length - 1].code, expectedCode)
    assert.equal(errors[errors.length - 1].recoverable, expectedRecoverable)
    rec.emitEnd()
  }
})
