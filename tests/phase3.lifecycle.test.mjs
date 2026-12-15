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
  let throwOnAbort = false
  class Recognition {
    constructor() { instances.push(this) }
    start() {
      if (throwOnStart) throw new Error('start failed')
      assert.equal(instances.filter((rec) => rec.active).length, 0, 'another recognizer is already active')
      this.active = true
    }
    stop() { this.stopped = true }
    abort() {
      this.aborted = true
      if (throwOnAbort) throw new Error('abort failed')
    }
    emit(results, resultIndex = 0) {
      this.onresult?.({ resultIndex, results: results.map(([text, isFinal = false]) => ({ isFinal, 0: { transcript: text, confidence: 1 } })) })
    }
    begin() { this.onstart?.() }
    end() { this.active = false; this.onend?.() }
    error(code) { this.onerror?.({ error: code }) }
  }
  const provider = new BrowserSpeechProvider({ SpeechRecognition: Recognition })
  const controller = new PresentationSessionController(text, 'session-1', provider)
  return { controller, provider, instances, failStart: () => { throwOnStart = true }, allowStart: () => { throwOnStart = false }, failAbort: () => { throwOnAbort = true } }
}

function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10_000 })
  return async (ms) => {
    t.mock.timers.tick(ms)
    // BrowserSpeechProvider schedules a serialized start on a microtask.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  }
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
  old.end()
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
  assert.equal(controller.snapshot.alignment.lastMatch.transcript.map((word) => word.text).join(' '), 'three four')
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
  assert.equal(instances[0].aborted, true)
  instances[0].end()
  assert.equal(instances[0].onresult, null)
  allowStart()
  await controller.start()
  instances[1].begin()
  controller.pause()
  instances[1].end()
  failStart()
  await controller.resume()
  assert.equal(controller.snapshot.status, 'error')
  assert.notEqual(instances[2].onresult, null)
  instances[2].end()
  assert.equal(instances[2].onresult, null)
  controller.dispose()
})

test('unexpected end restarts on backoff and preserves committed progress and active duration', async (t) => {
  const tick = clock(t)
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  instances[0].emit([['one two', true]])
  await tick(2400)
  instances[0].end()
  assert.equal(controller.snapshot.status, 'reconnecting')
  assert.equal(controller.snapshot.providerStatus, 'stopped')
  await tick(499)
  assert.equal(instances.length, 1)
  await tick(1)
  assert.equal(instances.length, 2)
  assert.equal(controller.snapshot.status, 'reconnecting')
  assert.equal(controller.snapshot.providerStatus, 'starting')
  instances[1].begin()
  instances[1].emit([['three four', true]])
  assert.equal(controller.snapshot.alignment.committedCursor, 4)
  await tick(1600)
  controller.pause()
  instances[1].end()
  await tick(20_000)
  assert.equal(controller.snapshot.elapsedSeconds, 4)
  assert.equal(controller.snapshot.startedAt, 10_000)
  assert.equal(instances.length, 2)
  controller.dispose()
})

for (const [error, expected] of [['not-allowed', 'permission-denied'], ['language-not-supported', 'language-not-supported']]) {
  test(`manual restart after ${expected} retains committed progress and elapsed time`, async (t) => {
    const tick = clock(t)
    const { controller, instances } = fixture()
    await controller.start()
    instances[0].begin()
    instances[0].emit([['one two', true], ['three four']])
    await tick(2100)
    instances[0].error(error)
    assert.equal(controller.snapshot.status, 'error')
    assert.equal(controller.snapshot.error.code, expected)
    assert.equal(controller.snapshot.alignment.committedCursor, 2)
    assert.equal(controller.snapshot.alignment.tentativeCursor, 2)
    assert.equal(instances[0].aborted, true)
    await tick(20_000)
    assert.equal(instances.length, 1)
    assert.notEqual(instances[0].onresult, null)
    instances[0].end()
    assert.equal(instances[0].onresult, null)
    await controller.start()
    assert.equal(controller.snapshot.alignment.committedCursor, 2)
    assert.equal(controller.snapshot.elapsedSeconds, 2)
    assert.equal(controller.snapshot.startedAt, 10_000)
    instances[1].begin()
    instances[1].emit([['three four', true]])
    assert.equal(controller.snapshot.alignment.committedCursor, 4)
    assert.deepEqual(controller.engine.lifecycle.snapshot().sealedSegmentIds, ['browser-run-1-result-0', 'browser-run-2-result-0'])
    controller.reset()
    assert.equal(controller.snapshot.alignment.committedCursor, 0)
    assert.deepEqual(controller.engine.lifecycle.snapshot().segments, [])
    assert.equal(controller.snapshot.elapsedSeconds, 0)
    assert.equal(controller.snapshot.startedAt, null)
    await tick(10_000)
    assert.equal(instances.length, 2)
    controller.dispose()
  })
}

for (const error of ['no-speech', 'network']) {
  test(`${error} without onend aborts before reconnecting and ignores stale callbacks`, async (t) => {
    const tick = clock(t)
    const { controller, instances } = fixture()
    await controller.start()
    const old = instances[0]
    old.begin()
    old.emit([['one two', true]])
    const stale = [old.onstart, old.onerror, old.onend, old.onresult]
    old.error(error)
    assert.equal(controller.snapshot.status, 'reconnecting')
    assert.equal(controller.snapshot.providerStatus, 'stopping')
    assert.equal(old.aborted, true)
    await tick(349)
    assert.equal(instances.length, 1)
    await tick(1)
    assert.equal(controller.snapshot.providerStatus, 'termination-unconfirmed')
    assert.equal(controller.snapshot.status, 'error')
    assert.equal(instances.length, 1)
    old.end()
    assert.equal(controller.snapshot.providerStatus, 'stopped')
    await tick(499)
    assert.equal(instances.length, 1)
    await tick(1)
    assert.equal(instances.length, 2)
    instances[1].begin()
    stale[0]()
    stale[1]({ error: 'not-allowed' })
    stale[2]()
    stale[3]({ resultIndex: 1, results: [{}, { isFinal: true, 0: { transcript: 'three four' } }] })
    assert.equal(controller.snapshot.status, 'listening')
    assert.equal(controller.snapshot.alignment.committedCursor, 2)
    instances[1].emit([['three four', true]])
    assert.equal(controller.snapshot.alignment.committedCursor, 4)
    controller.dispose()
  })
}

test('explicit finish accepts a final before end and reset clears progress', async () => {
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  const finishing = controller.finish()
  assert.equal(instances[0].stopped, true)
  assert.notEqual(instances[0].aborted, true)
  instances[0].emit([['one two', true]])
  instances[0].end()
  const finished = await finishing
  assert.equal(finished.status, 'stopped')
  assert.equal(finished.alignment.committedCursor, 2)
  controller.reset()
  assert.equal(controller.snapshot.alignment.committedCursor, 0)
  controller.dispose()
})

for (const [operation, status] of [['pause', 'paused'], ['stop', 'stopped']]) {
  test(`${operation} fences late finals, aborts without onend, and never auto-restarts`, async (t) => {
    const tick = clock(t)
    const { controller, instances } = fixture()
    await controller.start()
    const old = instances[0]
    old.begin()
    old.emit([['one two', true], ['three four']])
    assert.equal(controller.snapshot.alignment.tentativeCursor, 4)
    const late = old.onresult
    controller[operation]()
    assert.equal(old.stopped, true)
    assert.equal(controller.snapshot.providerStatus, 'stopping')
    old.emit([['one two', true], ['three four', true]], 1)
    assert.equal(controller.snapshot.alignment.committedCursor, 2)
    assert.equal(controller.snapshot.alignment.tentativeCursor, 2)
    await tick(999)
    assert.notEqual(old.aborted, true)
    await tick(1)
    assert.equal(old.aborted, true)
    assert.equal(controller.snapshot.providerStatus, 'stopping')
    await tick(350)
    assert.equal(controller.snapshot.status, status)
    assert.equal(controller.snapshot.providerStatus, 'termination-unconfirmed')
    late({ resultIndex: 1, results: [{}, { isFinal: true, 0: { transcript: 'three four' } }] })
    await tick(20_000)
    assert.equal(instances.length, 1)
    assert.equal(controller.snapshot.alignment.committedCursor, 2)
    old.end()
    assert.equal(controller.snapshot.providerStatus, 'stopped')
    await controller.start()
    instances[1].begin()
    instances[1].emit([['three four', true]])
    assert.equal(controller.snapshot.alignment.committedCursor, 4)
    controller.dispose()
  })
}

test('rapid stop and duplicate manual starts wait for the previous abort', async (t) => {
  const tick = clock(t)
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].begin()
  controller.stop()
  const replacements = [controller.start(), controller.start()]
  assert.equal(instances[0].aborted, true)
  await tick(349)
  assert.equal(instances.length, 1)
  await tick(1)
  assert.equal(instances.length, 1)
  await Promise.all(replacements)
  assert.equal(instances.length, 1)
  instances[0].end()
  await controller.start()
  assert.equal(instances.length, 2)
  instances[1].begin()
  assert.equal(controller.snapshot.status, 'listening')
  controller.dispose()
})

for (const operation of ['reset', 'dispose']) {
  test(`${operation} remains safe when abort does not receive onend`, async (t) => {
    const tick = clock(t)
    const { controller, instances } = fixture()
    await controller.start()
    instances[0].begin()
    controller[operation]()
    await tick(350)
    assert.equal(instances.length, 1)
    assert.equal(controller.snapshot.providerStatus, 'termination-unconfirmed')
    instances[0].end()
    assert.equal(controller.snapshot.providerStatus, 'stopped')
    if (operation === 'reset') {
      await controller.start()
      assert.equal(instances.length, 2)
    } else {
      await controller.start()
      assert.equal(instances.length, 1)
    }
    controller.dispose()
  })
}

test('reports unconfirmed shutdown when abort fails and waits for a real end before replacing', async (t) => {
  const tick = clock(t)
  const { controller, instances, failAbort } = fixture()
  await controller.start()
  instances[0].begin()
  instances[0].emit([['one two', true]])
  failAbort()
  controller.pause()
  await tick(1000)
  assert.equal(controller.snapshot.status, 'paused')
  assert.equal(controller.snapshot.providerStatus, 'termination-unconfirmed')
  assert.equal(instances[0].active, true)
  await controller.resume()
  assert.equal(instances.length, 1)
  assert.equal(controller.snapshot.providerStatus, 'termination-unconfirmed')
  instances[0].end()
  assert.equal(controller.snapshot.providerStatus, 'stopped')
  await controller.start()
  assert.equal(instances.length, 2)
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  instances[1].end()
  controller.dispose()
})

test('backoff doubles to a four-second cap and stops after five retries without recognition activity', async (t) => {
  const tick = clock(t)
  const { controller, instances } = fixture()
  await controller.start()
  for (const [index, delay] of [500, 1000, 2000, 4000, 4000].entries()) {
    instances[index].begin()
    instances[index].end()
    assert.equal(controller.snapshot.status, 'reconnecting')
    await tick(delay - 1)
    assert.equal(instances.length, index + 1)
    await tick(1)
    assert.equal(instances.length, index + 2)
  }
  instances[5].begin()
  instances[5].end()
  assert.equal(controller.snapshot.status, 'error')
  assert.match(controller.snapshot.error.message, /five attempts/)
  await tick(20_000)
  assert.equal(instances.length, 6)
  controller.dispose()
})

test('recognition activity resets the retry counter and backoff', async (t) => {
  const tick = clock(t)
  const { controller, instances } = fixture()
  await controller.start()
  instances[0].end()
  await tick(500)
  instances[1].end()
  await tick(1000)
  instances[2].begin()
  instances[2].emit([['one two', true]])
  instances[2].end()
  await tick(499)
  assert.equal(instances.length, 3)
  await tick(1)
  assert.equal(instances.length, 4)
  assert.equal(controller.snapshot.alignment.committedCursor, 2)
  controller.dispose()
})

for (const operation of ['pause', 'stop', 'reset', 'dispose']) {
  test(`${operation} cancels an already scheduled automatic restart`, async (t) => {
    const tick = clock(t)
    const { controller, instances } = fixture()
    await controller.start()
    instances[0].begin()
    instances[0].end()
    assert.equal(controller.snapshot.status, 'reconnecting')
    controller[operation]()
    await tick(20_000)
    if (operation === 'dispose') await controller.start()
    assert.equal(instances.length, 1)
    controller.dispose()
  })
}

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
