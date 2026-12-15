import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { matchTranscript, prepareScript, tokenizeTranscript } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
const prepare = (text) => prepareScript('script-1', 'revision-1', text)

test('matches normal sequential speech with evidence and full confidence', () => {
  const result = matchTranscript(prepare('Good morning everyone.'), 'Good morning everyone.', { cursor: 0 })
  assert.equal(result.confidence, 1)
  assert.equal(result.suggestedCursor, 3)
  assert.equal(result.evidence.length, 3)
  assert.ok(result.evidence.every((item) => item.operation === 'match'))
})

test('handles fillers, skipped script words, and extra speech without fabricating transcript words', () => {
  const result = matchTranscript(prepare('We will begin the presentation now.'), 'um We will presentation now extra', { cursor: 0 })
  assert.equal(result.suggestedCursor, 6)
  assert.ok(result.insertionCount >= 2)
  assert.ok(result.deletionCount >= 1)
  assert.ok(result.confidence < 1)
  assert.equal(result.transcript.some((word) => word.normalized === 'extra'), true)
})

test('uses a bounded deterministic candidate ranking for repeated words', () => {
  const document = prepare('go go now')
  const first = matchTranscript(document, 'go', { cursor: 0, windowBack: 2, windowForward: 3 })
  const second = matchTranscript(document, 'go', { cursor: 0, windowBack: 2, windowForward: 3 })
  assert.deepEqual(first, second)
  assert.equal(first.ambiguous, true)
  assert.equal(first.suggestedCursor, 1)
})

test('aligns Bengali script and preserves transcript token offsets', () => {
  const transcript = tokenizeTranscript('এটি একটি বাক্য।', 'bn-segment', 2)
  const result = matchTranscript(prepare('এটি একটি বাক্য। পরের অংশ।'), transcript, { cursor: 0 })
  assert.equal(result.suggestedCursor, 3)
  assert.equal(result.confidence, 1)
  assert.equal(transcript[0].startOffset, 0)
  assert.equal(transcript[2].text, 'বাক্য')
})

test('supports local forward windows without searching an unbounded script', () => {
  const document = prepare(Array.from({ length: 200 }, (_, index) => `word${index}`).join(' '))
  const result = matchTranscript(document, 'word150 word151', { cursor: 150, windowBack: 4, windowForward: 8 })
  assert.equal(result.suggestedCursor, 152)
  assert.ok(result.candidates.every((candidate) => candidate.startTokenIndex >= 146 && candidate.startTokenIndex <= 158))
})

test('does not classify ordinary lexical words as fillers by default', () => {
  const result = matchTranscript(prepare('you know the answer'), 'you know the answer', { cursor: 0 })
  assert.equal(result.confidence, 1)
  assert.equal(result.insertionCount, 0)
  assert.equal(result.evidence.length, 4)
})

test('preserves configurable filler behavior', () => {
  const result = matchTranscript(prepare('begin now'), 'you begin now', { cursor: 0, fillers: ['you'] })
  assert.equal(result.insertionCount, 1)
  assert.ok(result.confidence < 1)
})

test('deduplicates identical alignment evidence from shifted window starts without suppressing genuine ambiguity', () => {
  const skippedLead = matchTranscript(prepare('alpha beta gamma delta'), 'gamma delta', { cursor: 0, windowBack: 2, windowForward: 6 })
  assert.equal(skippedLead.ambiguous, false)
  assert.equal(skippedLead.suggestedCursor, 4)
  assert.deepEqual(skippedLead.evidence.map((item) => item.scriptTokenIndex), [2, 3])
  assert.ok(skippedLead.candidates.length >= 1)
  assert.equal(
    new Set(skippedLead.candidates.map((candidate) => candidate.evidence.map((item) => `${item.operation}:${item.scriptTokenIndex}`).join(','))).size,
    skippedLead.candidates.length,
  )

  const repeatedSections = prepare('we begin now and cover first topic then pause then we begin now with second topic')
  const ambiguous = matchTranscript(repeatedSections, 'we begin now', { cursor: 5, windowBack: 8, windowForward: 10 })
  assert.equal(ambiguous.ambiguous, true)
  assert.equal(ambiguous.candidates.length >= 2, true)
  assert.notEqual(
    ambiguous.candidates[0].evidence.map((item) => item.scriptTokenIndex).join(','),
    ambiguous.candidates[1].evidence.map((item) => item.scriptTokenIndex).join(','),
  )
})

test('long matching preserves absolute script indices and original transcript offsets across chunks', () => {
  const words = Array.from({ length: 240 }, (_, index) => `word${index}`)
  const spoken = words.slice(73, 218).join('  ')
  const result = matchTranscript(prepare(words.join(' ')), spoken, { cursor: 73 })
  assert.equal(result.suggestedCursor, 218)
  assert.equal(result.ambiguous, false)
  assert.deepEqual(result.evidence.map((item) => item.transcriptWordIndex), words.slice(73, 218).map((_, index) => index))
  assert.deepEqual(result.operations.map((item) => item.scriptTokenIndex), words.slice(73, 218).map((_, index) => 73 + index))
  for (const word of result.transcript) assert.equal(spoken.slice(word.startOffset, word.endOffset), word.text)
})
