import { build } from 'esbuild'
import { performance } from 'node:perf_hooks'
import os from 'node:os'

const bundled = await build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { TranscriptLifecycle, matchTranscript, prepareScript } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

const scriptText = Array.from({ length: 5000 }, (_, index) => `word${index}`).join(' ')
const document = prepareScript('benchmark-script', 'revision-1', scriptText)
const transcriptText = 'word2500 word2501 word2502 word2503'
const sizes = [100, 1000, 10000, 50000]

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))
  return sorted[index]
}

function event(sessionId, index, sequence) {
  return { sessionId, segmentId: `segment-${index}`, revision: 0, kind: 'interim', text: `word${index % 5000}`, receiveSequence: sequence }
}

function measureLifecycle(size, order) {
  const sessionId = `benchmark-${order}-${size}`
  const lifecycle = new TranscriptLifecycle(sessionId)
  const latencies = []
  const before = process.memoryUsage().heapUsed
  const start = performance.now()
  const indices = order === 'sequential'
    ? Array.from({ length: size }, (_, index) => index)
    : Array.from({ length: size }, (_, index) => size - index - 1)
  for (const index of indices) {
    const operationStart = performance.now()
    lifecycle.ingest(event(sessionId, index, index))
    latencies.push(performance.now() - operationStart)
  }
  const totalMs = performance.now() - start
  const after = process.memoryUsage().heapUsed
  return {
    totalMs: Number(totalMs.toFixed(3)),
    averageMs: Number((totalMs / size).toFixed(6)),
    p50Ms: Number(percentile(latencies, 0.5).toFixed(6)),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(6)),
    heapDeltaBytes: after - before,
    finalExpectedSequence: lifecycle.snapshot().expectedReceiveSequence,
    finalBufferedCount: lifecycle.snapshot().bufferedCount,
  }
}

function measureSnapshots(size) {
  const sessionId = `snapshot-${size}`
  const lifecycle = new TranscriptLifecycle(sessionId)
  for (let index = 0; index < size; index += 1) lifecycle.ingest(event(sessionId, index, index))
  const iterations = 100
  const latencies = []
  const before = process.memoryUsage().heapUsed
  const start = performance.now()
  for (let index = 0; index < iterations; index += 1) {
    const operationStart = performance.now()
    lifecycle.snapshot()
    latencies.push(performance.now() - operationStart)
  }
  const totalMs = performance.now() - start
  const after = process.memoryUsage().heapUsed
  return {
    iterations,
    totalMs: Number(totalMs.toFixed(3)),
    averageMs: Number((totalMs / iterations).toFixed(6)),
    p50Ms: Number(percentile(latencies, 0.5).toFixed(6)),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(6)),
    heapDeltaBytes: after - before,
    segmentCount: lifecycle.snapshot().segments.length,
  }
}

const matchIterations = 100
const matchStart = performance.now()
let lastMatch
for (let index = 0; index < matchIterations; index += 1) {
  lastMatch = matchTranscript(document, transcriptText, { cursor: 2500, windowBack: 24, windowForward: 64 })
}
const matchElapsed = performance.now() - matchStart

const lifecycle = {}
const snapshots = {}
for (const size of sizes) {
  lifecycle[`sequential${size}`] = measureLifecycle(size, 'sequential')
  lifecycle[`outOfOrder${size}`] = measureLifecycle(size, 'out-of-order')
  snapshots[size] = measureSnapshots(size)
}

console.log(JSON.stringify({
  conditions: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuCount: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    scriptTokens: document.tokens.length,
    matchIterations,
    transcriptWords: 4,
    windowBack: 24,
    windowForward: 64,
    lifecycleSizes: sizes,
    snapshotIterations: 100,
  },
  results: {
    matcher: {
      totalMs: Number(matchElapsed.toFixed(3)),
      averageMs: Number((matchElapsed / matchIterations).toFixed(3)),
      finalConfidence: lastMatch.confidence,
    },
    lifecycle,
    snapshots,
    memoryNote: 'heapDeltaBytes is an observational process.heapUsed delta without forced GC; no bounded-memory claim is made.',
  },
}))
