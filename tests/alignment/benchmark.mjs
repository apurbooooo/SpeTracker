import { build } from 'esbuild'
import { performance } from 'node:perf_hooks'

const bundled = await build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { TranscriptLifecycle, matchTranscript, prepareScript } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

const scriptText = Array.from({ length: 5000 }, (_, index) => `word${index}`).join(' ')
const document = prepareScript('benchmark-script', 'revision-1', scriptText)
const transcriptText = 'word2500 word2501 word2502 word2503'
const matchIterations = 100
const eventIterations = 10000

const matchStart = performance.now()
let lastMatch
for (let index = 0; index < matchIterations; index++) {
  lastMatch = matchTranscript(document, transcriptText, { cursor: 2500, windowBack: 24, windowForward: 64 })
}
const matchElapsed = performance.now() - matchStart

const lifecycle = new TranscriptLifecycle('benchmark-session')
const lifecycleStart = performance.now()
for (let index = 0; index < eventIterations; index++) {
  lifecycle.ingest({ sessionId: 'benchmark-session', segmentId: `segment-${index}`, revision: 0, kind: 'interim', text: `word${index % 5000}`, receiveSequence: index })
}
const lifecycleElapsed = performance.now() - lifecycleStart

console.log(JSON.stringify({
  conditions: {
    node: process.version,
    scriptTokens: document.tokens.length,
    matchIterations,
    transcriptWords: 4,
    windowBack: 24,
    windowForward: 64,
    lifecycleEvents: eventIterations,
  },
  results: {
    matcherTotalMs: Number(matchElapsed.toFixed(3)),
    matcherAverageMs: Number((matchElapsed / matchIterations).toFixed(3)),
    lifecycleTotalMs: Number(lifecycleElapsed.toFixed(3)),
    lifecycleAverageMs: Number((lifecycleElapsed / eventIterations).toFixed(3)),
    finalMatchConfidence: lastMatch.confidence,
    finalExpectedSequence: lifecycle.snapshot().expectedReceiveSequence,
  },
}))
