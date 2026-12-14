import { build } from 'esbuild'
import { performance } from 'node:perf_hooks'
import os from 'node:os'

const [alignmentBundle, speechBundle] = await Promise.all([
  build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false }),
  build({ entryPoints: ['src/features/speech/speechProvider.ts'], bundle: true, platform: 'node', format: 'esm', write: false }),
])

const { AdaptiveAlignmentEngine, prepareScript, tokenizeComparison } = await import(
  `data:text/javascript;base64,${Buffer.from(alignmentBundle.outputFiles[0].text).toString('base64')}`
)
const { TranscriptAdapter } = await import(
  `data:text/javascript;base64,${Buffer.from(speechBundle.outputFiles[0].text).toString('base64')}`
)

function percentile(values, fraction) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))
  return sorted[index]
}

/** Standard token-level Levenshtein Word Error Rate over normalized comparison tokens. */
function computeWer(referenceText, hypothesisText) {
  const ref = tokenizeComparison(referenceText).map((token) => token.normalized)
  const hyp = tokenizeComparison(hypothesisText).map((token) => token.normalized)
  const rows = ref.length + 1
  const cols = hyp.length + 1
  const dp = new Int32Array(rows * cols)
  for (let i = 0; i < rows; i++) dp[i * cols] = i
  for (let j = 0; j < cols; j++) dp[j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1
      dp[i * cols + j] = Math.min(
        dp[(i - 1) * cols + j] + 1,
        dp[i * cols + (j - 1)] + 1,
        dp[(i - 1) * cols + (j - 1)] + cost,
      )
    }
  }
  const edits = dp[ref.length * cols + hyp.length]
  return {
    referenceWords: ref.length,
    hypothesisWords: hyp.length,
    edits,
    wer: ref.length === 0 ? 0 : Number((edits / ref.length).toFixed(4)),
  }
}

const referenceScript = [
  'Good morning everyone and thank you for being here.',
  'Today I want to talk about the small decisions that shape a big idea.',
  'A good presentation is a promise to make an idea easier to carry from one mind to another.',
  'So this is not a talk about being perfect. It is a talk about being present. Thank you.',
].join(' ')

// Deterministic synthetic recognition trace (NOT real microphone audio).
const syntheticStream = [
  { runId: 'run-1', resultIndex: 0, kind: 'interim', text: 'Good morning', confidence: 0.85, providerTimestampMs: 120 },
  { runId: 'run-1', resultIndex: 0, kind: 'interim', text: 'Good morning everyone', confidence: 0.88, providerTimestampMs: 260 },
  { runId: 'run-1', resultIndex: 0, kind: 'final', text: 'Good morning everyone and thank you for being here', confidence: 0.94, providerTimestampMs: 540 },
  { runId: 'run-1', resultIndex: 1, kind: 'interim', text: 'Today I want to talk', confidence: 0.82, providerTimestampMs: 790 },
  { runId: 'run-1', resultIndex: 1, kind: 'final', text: 'Today I want to talk about small decisions that shape a big idea', confidence: 0.91, providerTimestampMs: 1220 },
  { runId: 'run-1', resultIndex: 2, kind: 'interim', text: 'A good presentation is a promise', confidence: 0.87, providerTimestampMs: 1490 },
  { runId: 'run-1', resultIndex: 2, kind: 'final', text: 'A good presentation is a promise to make an idea easier to carry from one mind to another', confidence: 0.95, providerTimestampMs: 2150 },
  { runId: 'run-1', resultIndex: 3, kind: 'interim', text: 'So this is not a talk about being perfect', confidence: 0.9, providerTimestampMs: 2430 },
  { runId: 'run-1', resultIndex: 3, kind: 'final', text: 'So this is not a talk about being perfect It is a talk about being present Thank you', confidence: 0.96, providerTimestampMs: 3010 },
]

function measurePipeline(scriptText, events) {
  const document = prepareScript('bench-script', 'rev-1', scriptText)
  const adapter = new TranscriptAdapter('bench-session', 'synthetic-fixture', 'en-US')
  const engine = new AdaptiveAlignmentEngine(document, 'bench-session')

  const adapterLatenciesMs = []
  const engineLatenciesMs = []
  const interimDeltasMs = []
  const finalDeltasMs = []
  let lastInterimTs = null
  let lastFinalTs = null
  const finalTexts = []

  const heapBefore = process.memoryUsage().heapUsed
  const cpuBefore = process.cpuUsage()
  const wallStart = performance.now()

  for (const raw of events) {
    if (raw.kind === 'interim') {
      if (lastInterimTs !== null) interimDeltasMs.push(raw.providerTimestampMs - lastInterimTs)
      lastInterimTs = raw.providerTimestampMs
    } else if (raw.kind === 'final') {
      if (lastFinalTs !== null) finalDeltasMs.push(raw.providerTimestampMs - lastFinalTs)
      lastFinalTs = raw.providerTimestampMs
      finalTexts.push(raw.text)
    }

    const t0 = performance.now()
    const adapted = adapter.adapt(raw)
    const t1 = performance.now()
    adapterLatenciesMs.push(t1 - t0)

    if (adapted) {
      const t2 = performance.now()
      engine.ingest(adapted)
      const t3 = performance.now()
      engineLatenciesMs.push(t3 - t2)
    }
  }

  const wallTotalMs = performance.now() - wallStart
  const cpuDelta = process.cpuUsage(cpuBefore)
  const heapAfter = process.memoryUsage().heapUsed

  return {
    scriptTokens: document.tokens.length,
    eventCount: events.length,
    finalCommittedCursor: engine.currentState.committedCursor,
    adapterLatencyMs: {
      p50: Number(percentile(adapterLatenciesMs, 0.5).toFixed(4)),
      p95: Number(percentile(adapterLatenciesMs, 0.95).toFixed(4)),
    },
    alignmentEngineLatencyMs: {
      p50: Number(percentile(engineLatenciesMs, 0.5).toFixed(4)),
      p95: Number(percentile(engineLatenciesMs, 0.95).toFixed(4)),
    },
    syntheticProviderTimestampsMs: {
      interimUpdateIntervalP50: Number(percentile(interimDeltasMs, 0.5).toFixed(2)),
      interimUpdateIntervalP95: Number(percentile(interimDeltasMs, 0.95).toFixed(2)),
      finalUpdateIntervalP50: Number(percentile(finalDeltasMs, 0.5).toFixed(2)),
      finalUpdateIntervalP95: Number(percentile(finalDeltasMs, 0.95).toFixed(2)),
    },
    syntheticWer: computeWer(scriptText, finalTexts.join(' ')),
    cpuUserMs: Number((cpuDelta.user / 1000).toFixed(3)),
    cpuSystemMs: Number((cpuDelta.system / 1000).toFixed(3)),
    wallTotalMs: Number(wallTotalMs.toFixed(3)),
    heapDeltaBytes: heapAfter - heapBefore,
  }
}

// Long-session simulation: 2000-token script, 1000 events (interim + final pairs).
const longTokens = Array.from({ length: 2000 }, (_, i) => `word${i}`)
const longScript = longTokens.join(' ')
const longEvents = []
let ts = 0
for (let i = 0; i < longTokens.length; i += 4) {
  const segIndex = i / 4
  const partial = longTokens.slice(i, i + 2).join(' ')
  const full = longTokens.slice(i, i + 4).join(' ')
  ts += 180
  longEvents.push({ runId: 'run-1', resultIndex: segIndex, kind: 'interim', text: partial, confidence: 0.9, providerTimestampMs: ts })
  ts += 320
  longEvents.push({ runId: 'run-1', resultIndex: segIndex, kind: 'final', text: full, confidence: 0.95, providerTimestampMs: ts })
}

console.log(JSON.stringify({
  conditions: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuCount: os.cpus().length,
    audioSource: 'UNVERIFIED_SYNTHETIC_FIXTURE (no live microphone audio or real ASR inference in Node CI)',
  },
  shortSample: measurePipeline(referenceScript, syntheticStream),
  longSessionSimulation: measurePipeline(longScript, longEvents),
  unverifiedMetrics: {
    realAudioToTranscriptLatencyMs: 'unverified (requires real microphone / recorded audio browser harness)',
    realMicrophoneWer: 'unverified (synthetic fixture WER only above)',
    uiRenderingLatencyMs: 'unverified (Node benchmark; requires browser Performance measurement)',
  },
}, null, 2))
