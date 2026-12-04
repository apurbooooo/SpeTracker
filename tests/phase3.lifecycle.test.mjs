import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundle = await build({ entryPoints: ['src/features/presentation/usePresentationSession.ts', 'src/features/presentation/studioModel.ts', 'src/features/speech/speechProvider.ts'], bundle: true, platform: 'node', format: 'esm', outdir: 'out', write: false })
const loaded = await Promise.all(bundle.outputFiles.map((file) => import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`)))
const controllerModule = loaded.find((entry) => entry.PresentationSessionController)
const studioModule = loaded.find((entry) => entry.readingPieces)
const { PresentationSessionController } = controllerModule
const { BrowserSpeechProvider } = loaded.find((entry) => entry.BrowserSpeechProvider)
const { demoCursorAt, readingPieces, readingProgress } = studioModule

function fixture(text = 'one two three four five six') {
  const instances = []
  let throwOnStart = false
  class Recognition {
    constructor() { instances.push(this) }
    start() { if (throwOnStart) throw new Error('start failed'); this.started = true }
    stop() { this.stopped = true }
    abort() { this.aborted = true }
    emit(results, resultIndex = 0) {
      this.onresult?.({ resultIndex, results: results.map(([text, isFinal = false]) => ({ isFinal, 0: { transcript: text, confidence: 1 } })) })
    }
    begin() { this.onstart?.() }
    end() { this.onend?.() }
    error(code) { this.onerror?.({ error: code }) }
  }
  const provider = new BrowserSpeechProvider({ SpeechRecognition: Recognition })
  const controller = new PresentationSessionController(text, 'session-1', provider)
  return { controller, provider, instances, failStart: () => { throwOnStart = true }, allowStart: () => { throwOnStart = false } }
}

test('final speech survives pause and repeated resumed result-index zero', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  instances[0].emit([['one two', true]])
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  for (const [run, speech, expected] of [[1, 'three four', 4], [2, 'five six', 6]]) {
    controller.pause()
    instances[run - 1].end()
    await controller.resume()
    instances[run].begin()
    instances[run].emit([[speech, true]])
    assert.equal(controller.snapshot.alignment.committedCursor, expected)
    assert.equal(controller.snapshot.alignment.diagnostics.lastEvent, 'final')
  }
  controller.dispose()
})

test('superseded callbacks cannot alter a restarted session', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  const old = instances[0]
  const stale = { start: old.onstart, result: old.onresult, error: old.onerror, end: old.onend }
  old.begin()
  controller.pause()
  await controller.resume()
  const newer = instances[1]
  stale.start?.()
  assert.equal(controller.snapshot.status, 'starting')
  stale.result?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'one two' } }] })
  stale.error?.({ error: 'not-allowed' })
  stale.end?.()
  assert.equal(controller.snapshot.status, 'starting')
  newer.begin()
  assert.equal(controller.snapshot.status, 'listening')
  assert.equal(controller.snapshot.alignment.committedCursor, 0)
  assert.equal(old.onresult, null)
  newer.emit([['one two', true]])
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  controller.dispose()
})

test('shrinking interim list retracts tentative progress and retains finals', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  const r = instances[0]
  r.begin()
  r.emit([['one two', true], ['three four'], ['five six']])
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  assert.ok(controller.snapshot.alignment.tentativeCursor >= 2)
  r.emit([['one two', true]], 1) // resultIndex equals the new length
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  assert.equal(controller.snapshot.alignment.tentativeCursor, 2)
  assert.equal(controller.engine.lifecycle.snapshot().segments.length, 1)
  r.emit([['one two', true], ['three']])
  r.emit([['one two', true], ['three four']])
  assert.equal(controller.engine.lifecycle.snapshot().segments.length, 2)
  controller.dispose()
})

test('shrinking only the last interim retains the earlier tentative result', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  const r = instances[0]
  r.begin()
  r.emit([['one two', true], ['three four'], ['five six']])
  r.emit([['one two', true], ['three four']], 2)
  const segments = controller.engine.lifecycle.snapshot().segments
  assert.equal(segments.length, 2)
  assert.equal(segments[1].text, 'three four')
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  assert.equal(controller.snapshot.alignment.tentativeCursor, 4)
  controller.dispose()
})

test('a finalized segment cannot be retracted', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  instances[0].emit([['one two', true]])
  const event = controller.adapter.adapt({ runId: 'run-1', resultIndex: 0, kind: 'retract', text: '' })
  assert.equal(event, null)
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  controller.dispose()
})

test('synchronous start failure cleans recognizer and resume reports error', async () => {
  const { controller, instances, failStart, allowStart } = fixture()
  failStart()
  await controller.start()
  assert.equal(controller.snapshot.status, 'error')
  assert.equal(instances[0].onresult, null)
  assert.equal(instances[0].aborted, true)
  allowStart()
  await controller.start()
  instances[1].begin()
  controller.pause()
  failStart()
  await controller.resume()
  assert.equal(controller.snapshot.status, 'error')
  assert.equal(instances[2].onresult, null)
  controller.dispose()
})

test('permission error, natural end, and restart preserve committed progress', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  instances[0].emit([['one two', true]])
  instances[0].end()
  assert.equal(controller.snapshot.status, 'stopped')
  await controller.start()
  instances[1].begin()
  instances[1].emit([['three four', true]])
  assert.equal(controller.snapshot.alignment.committedCursor, 4)
  instances[1].error('not-allowed')
  assert.equal(controller.snapshot.status, 'error')
  assert.equal(controller.snapshot.error.code, 'permission-denied')
  assert.equal(instances[1].onresult, null)
  controller.dispose()
})

test('graceful stop accepts a final before end and reset clears progress', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  controller.stop()
  assert.equal(instances[0].stopped, true)
  assert.notEqual(instances[0].aborted, true)
  instances[0].emit([['one two', true]])
  instances[0].end()
  assert.equal(controller.snapshot.status, 'stopped')
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  controller.reset()
  assert.equal(controller.snapshot.alignment.committedCursor, 0)
  controller.dispose()
})

test('active duration excludes pauses and stops at natural termination', async () => {
  const originalNow = Date.now
  let now = 10_000
  Date.now = () => now
  try {
    const { controller, instances } = fixture()
    await controller.start()
    instances[0].begin()
    now += 2_400
    controller.pause()
    assert.equal(controller.snapshot.elapsedSeconds, 2)
    now += 20_000
    instances[0].end()
    await controller.resume()
    instances[1].begin()
    now += 1_600
    instances[1].end()
    assert.equal(controller.snapshot.elapsedSeconds, 4)
    now += 3_000
    assert.equal(controller.snapshot.elapsedSeconds, 4)
    controller.dispose()
  } finally { Date.now = originalNow }
})

test('rapid stop then start aborts the superseded recognizer', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  controller.stop()
  assert.equal(controller.snapshot.status, 'stopping')
  await controller.start()
  assert.equal(instances[0].aborted, true)
  instances[1].begin()
  assert.equal(controller.snapshot.status, 'listening')
  controller.dispose()
})

test('graceful stop aborts after its bounded deadline when no end arrives', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  controller.stop()
  await new Promise((resolve) => setTimeout(resolve, 1050))
  assert.equal(instances[0].aborted, true)
  assert.equal(controller.snapshot.status, 'stopped')
  controller.dispose()
})

test('unsupported capability remains unsupported after stop and reset', async () => {
  const provider = new BrowserSpeechProvider({})
  const controller = new PresentationSessionController('one two', 'session-1', provider)
  await controller.start()
  controller.stop()
  controller.reset()
  assert.equal(controller.supported, false)
  assert.equal(controller.snapshot.status, 'unsupported')
  controller.dispose()
})

test('StrictMode effect cleanup and replay leaves the controller startable', async () => {
  const { controller, instances } = fixture()
  const unsubscribe = controller.subscribe(() => {})
  unsubscribe()
  controller.dispose()
  const replayUnsubscribe = controller.subscribe(() => {})
  await controller.start()
  instances[0].begin()
  assert.equal(controller.snapshot.status, 'listening')
  replayUnsubscribe()
  controller.dispose()
})

test('studio rendering preserves source text and token indexes', () => {
  const { controller } = fixture("Dr. Sen — বাংলা। don't pay 3.14 🚀 now")
  const pieces = readingPieces(controller.document, 'live', controller.snapshot.alignment, 0)
  assert.equal(pieces.map((piece) => piece.text).join(''), controller.document.originalText)
  assert.deepEqual(pieces.filter((piece) => piece.tokenIndex !== null).map((piece) => piece.tokenIndex), controller.document.tokens.map((token) => token.index))
  assert.ok(pieces.some((piece) => piece.text.includes('—')))
  assert.ok(pieces.some((piece) => piece.text.includes('🚀')))
  const demo = readingPieces(controller.document, 'demo', controller.snapshot.alignment, 2)
  assert.equal(demo.filter((piece) => piece.state === 'spoken').length, 2)
  assert.ok(readingProgress(controller.document.tokens.length, 2) > 0)
  assert.equal(controller.snapshot.alignment.committedCursor, 0)
  assert.equal(demoCursorAt(0, 1, controller.document.tokens.length), 0)
  assert.equal(demoCursorAt(3, 1, controller.document.tokens.length), 3)
  assert.equal(demoCursorAt(100, 1, controller.document.tokens.length), controller.document.tokens.length)
  controller.dispose()
})
