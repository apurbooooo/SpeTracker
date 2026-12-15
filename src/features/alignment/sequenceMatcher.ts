import { tokenizeComparison } from './tokenizer'
import type {
  MatchCandidate,
  MatchEvidence,
  MatchOperation,
  MatchResult,
  ScriptDocument,
  TranscriptWord,
} from './types'

const defaultFillers = new Set(['um', 'uh', 'erm', 'hmm'])

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child)
  }
  return value
}

export function tokenizeTranscript(text: string, segmentId = 'transcript', revision = 0): readonly TranscriptWord[] {
  return Object.freeze(tokenizeComparison(text).map((word, index) => {
    const display = word.text.replace(/[^\p{L}\p{M}\p{N}]+$/gu, '')
    return freeze({
    segmentId,
    revision,
    index,
    text: display,
    normalized: word.normalized,
    startOffset: word.startOffset,
    endOffset: word.startOffset + display.length,
  })}))
}

type Candidate = MatchCandidate & {
  suggestedCursor: number
  operations: readonly MatchOperation[]
  insertionCount: number
  deletionCount: number
  substitutionCount: number
  exactCount: number
  alignmentKey: string
}

const CHOICE_DELETE = 0
const CHOICE_DIAG = 1
const CHOICE_INSERT = 2
const DELETION_COST = 0.3
const SUBSTITUTION_COST = 1.25
const MAX_CHUNK_WORDS = 48

function alignCandidate(
  document: ScriptDocument,
  transcript: readonly TranscriptWord[],
  insertCosts: Float64Array,
  start: number,
  end: number,
  cursor: number,
): Candidate {
  const scriptLength = end - start
  const rows = transcript.length + 1
  const columns = scriptLength + 1
  const costs = new Float64Array(rows * columns)
  const choices = new Uint8Array(rows * columns)

  for (let column = 1; column < columns; column++) {
    costs[column] = costs[column - 1] + DELETION_COST
    choices[column] = CHOICE_DELETE
  }
  for (let row = 1; row < rows; row++) {
    costs[row * columns] = costs[(row - 1) * columns] + insertCosts[row - 1]
    choices[row * columns] = CHOICE_INSERT
  }

  for (let row = 1; row < rows; row++) {
    const wordNorm = transcript[row - 1].normalized
    const wordInsertCost = insertCosts[row - 1]
    const rowOffset = row * columns
    const prevRowOffset = (row - 1) * columns
    for (let column = 1; column < columns; column++) {
      const tokenNorm = document.tokens[start + column - 1].normalized
      const diagonal = costs[prevRowOffset + column - 1] + (wordNorm === tokenNorm ? 0 : SUBSTITUTION_COST)
      const insert = costs[prevRowOffset + column] + wordInsertCost
      const deleteScript = costs[rowOffset + column - 1] + DELETION_COST
      let bestCost = deleteScript
      let bestChoice = CHOICE_DELETE
      if (diagonal < bestCost) { bestCost = diagonal; bestChoice = CHOICE_DIAG }
      if (insert < bestCost) { bestCost = insert; bestChoice = CHOICE_INSERT }
      costs[rowOffset + column] = bestCost
      choices[rowOffset + column] = bestChoice
    }
  }

  const operations: MatchOperation[] = []
  const evidence: MatchEvidence[] = []
  let row = transcript.length
  let column = scriptLength
  let insertionCount = 0
  let deletionCount = 0
  let substitutionCount = 0
  let exactCount = 0
  while (row > 0 || column > 0) {
    const choice = choices[row * columns + column]
    if (choice === CHOICE_DIAG && row > 0 && column > 0) {
      const transcriptIndex = row - 1
      const scriptIndex = start + column - 1
      const exact = transcript[transcriptIndex].normalized === document.tokens[scriptIndex].normalized
      const cost = exact ? 0 : SUBSTITUTION_COST
      operations.push({ operation: exact ? 'match' : 'substitute', transcriptWordIndex: transcriptIndex, scriptTokenIndex: scriptIndex, cost })
      if (exact) {
        exactCount += 1
        evidence.push({ transcriptWordIndex: transcriptIndex, scriptTokenIndex: scriptIndex, operation: 'match', cost })
      } else {
        substitutionCount += 1
        evidence.push({ transcriptWordIndex: transcriptIndex, scriptTokenIndex: scriptIndex, operation: 'substitute', cost })
      }
      row -= 1
      column -= 1
    } else if (choice === CHOICE_DELETE && column > 0) {
      const scriptIndex = start + column - 1
      operations.push({ operation: 'delete', transcriptWordIndex: null, scriptTokenIndex: scriptIndex, cost: DELETION_COST })
      deletionCount += 1
      column -= 1
    } else if (row > 0) {
      const transcriptIndex = row - 1
      const cost = insertCosts[transcriptIndex]
      operations.push({ operation: 'insert', transcriptWordIndex: transcriptIndex, scriptTokenIndex: null, cost })
      insertionCount += 1
      row -= 1
    }
  }
  operations.reverse()
  evidence.reverse()
  let trailingDeletes = 0
  while (operations.length > 0 && operations[operations.length - 1].operation === 'delete') {
    operations.pop()
    trailingDeletes += 1
    deletionCount -= 1
  }
  const denominator = exactCount + substitutionCount + (insertionCount * 0.5) + (deletionCount * 0.5)
  const confidence = denominator === 0 ? 0 : exactCount / denominator
  let maxMatchedIndex = -1
  for (let i = 0; i < evidence.length; i++) {
    if (evidence[i].scriptTokenIndex > maxMatchedIndex) maxMatchedIndex = evidence[i].scriptTokenIndex
  }
  const suggestedCursor = maxMatchedIndex >= 0 ? maxMatchedIndex + 1 : start
  const endTokenIndex = maxMatchedIndex >= 0 ? maxMatchedIndex + 1 : start
  const totalCost = costs[transcript.length * columns + scriptLength]
  const score = totalCost - (trailingDeletes * DELETION_COST) - (exactCount * 0.5) + (Math.abs(start - cursor) * 0.25)
  const alignmentKey = evidence.length === 0
    ? 'none'
    : `${suggestedCursor}|${evidence.map((e) => `${e.operation}:${e.scriptTokenIndex}:${e.transcriptWordIndex}`).join(',')}`
  return {
    startTokenIndex: start,
    endTokenIndex,
    suggestedCursor,
    score,
    confidence,
    evidence,
    operations: Object.freeze(operations),
    insertionCount,
    deletionCount,
    substitutionCount,
    exactCount,
    alignmentKey,
  }
}

export interface MatcherOptions {
  readonly cursor?: number
  readonly windowBack?: number
  readonly windowForward?: number
  readonly fillers?: readonly string[]
}

export function matchTranscript(document: ScriptDocument, input: string | readonly TranscriptWord[], options: MatcherOptions = {}): MatchResult {
  const transcript = typeof input === 'string' ? tokenizeTranscript(input) : input
  const cursor = Math.max(0, Math.min(document.tokens.length, options.cursor ?? 0))
  const windowForward = Math.max(1, options.windowForward ?? 64)
  const chunkLimit = Math.min(MAX_CHUNK_WORDS, Math.max(1, Math.floor(windowForward * 0.75)))
  if (transcript.length <= windowForward || document.tokens.length === 0) {
    return matchWindow(document, transcript, cursor, options)
  }

  const chunkCount = Math.ceil(transcript.length / chunkLimit)
  const chunks: MatchResult[] = []
  let nextCursor = cursor
  for (let chunk = 0; chunk < chunkCount; chunk += 1) {
    const start = Math.floor(chunk * transcript.length / chunkCount)
    const end = Math.floor((chunk + 1) * transcript.length / chunkCount)
    const result = matchWindow(document, transcript.slice(start, end), nextCursor, chunk === 0 ? options : { ...options, windowBack: 0 })
    const evidence = result.evidence.map((item) => ({ ...item, transcriptWordIndex: start + item.transcriptWordIndex }))
    chunks.push({
      ...result,
      evidence,
      operations: result.operations.map((item) => ({ ...item, transcriptWordIndex: item.transcriptWordIndex === null ? null : start + item.transcriptWordIndex })),
      candidates: result.candidates.map((item) => ({
        ...item,
        evidence: item.evidence.map((match) => ({ ...match, transcriptWordIndex: start + match.transcriptWordIndex })),
      })),
    })
    if (result.ambiguous || result.confidence === 0) break
    nextCursor = result.suggestedCursor
  }

  const last = chunks[chunks.length - 1]
  const validChain = !last.ambiguous && last.confidence > 0
  return freeze({
    transcript: [...transcript],
    scriptRange: [chunks[0].scriptRange[0], last.scriptRange[1]],
    suggestedCursor: validChain ? last.suggestedCursor : cursor,
    score: chunks.reduce((sum, chunk) => sum + chunk.score, 0),
    confidence: chunks.reduce((minimum, chunk) => Math.min(minimum, chunk.confidence), 1),
    ambiguous: last.ambiguous,
    candidates: last.candidates,
    evidence: chunks.flatMap((chunk) => chunk.evidence),
    operations: chunks.flatMap((chunk) => chunk.operations),
    insertionCount: chunks.reduce((sum, chunk) => sum + chunk.insertionCount, 0),
    deletionCount: chunks.reduce((sum, chunk) => sum + chunk.deletionCount, 0),
    substitutionCount: chunks.reduce((sum, chunk) => sum + chunk.substitutionCount, 0),
  })
}

function matchWindow(document: ScriptDocument, transcript: readonly TranscriptWord[], cursor: number, options: MatcherOptions): MatchResult {
  const windowBack = Math.max(0, options.windowBack ?? 24)
  const windowForward = Math.max(1, options.windowForward ?? 64)
  const fillers = new Set(options.fillers ?? [...defaultFillers])
  if (transcript.length === 0 || document.tokens.length === 0 || cursor - windowBack >= document.tokens.length) {
    return freeze({ transcript: [...transcript], scriptRange: [cursor, cursor], suggestedCursor: cursor, score: 0, confidence: 0, ambiguous: false, candidates: [], evidence: [], operations: [], insertionCount: 0, deletionCount: 0, substitutionCount: 0 })
  }

  const insertCosts = new Float64Array(transcript.length)
  for (let i = 0; i < transcript.length; i++) insertCosts[i] = fillers.has(transcript[i].normalized) ? 0.15 : 0.9

  const firstStart = Math.max(0, cursor - windowBack)
  const lastStart = Math.min(document.tokens.length - 1, cursor + windowForward)
  const candidates: Candidate[] = []
  for (let start = firstStart; start <= lastStart; start++) {
    const end = Math.min(document.tokens.length, start + windowForward)
    candidates.push(alignCandidate(document, transcript, insertCosts, start, end, cursor))
  }
  candidates.sort((a, b) => a.score - b.score || b.exactCount - a.exactCount || a.startTokenIndex - b.startTokenIndex)
  const distinctCandidates: Candidate[] = []
  const seenAlignments = new Set<string>()
  for (const candidate of candidates) {
    if (seenAlignments.has(candidate.alignmentKey)) continue
    seenAlignments.add(candidate.alignmentKey)
    distinctCandidates.push(candidate)
  }
  const best = distinctCandidates[0]
  const second = distinctCandidates[1]
  const ambiguous = Boolean(second && Math.abs(second.score - best.score) <= 0.25 && second.exactCount === best.exactCount)
  const publicCandidates = distinctCandidates.slice(0, 3).map(({ startTokenIndex, endTokenIndex, score, confidence, evidence }) => ({ startTokenIndex, endTokenIndex, score, confidence, evidence }))
  return freeze({
    transcript: [...transcript],
    scriptRange: [best.startTokenIndex, best.endTokenIndex],
    suggestedCursor: best.suggestedCursor,
    score: best.score,
    confidence: best.confidence,
    ambiguous,
    candidates: publicCandidates,
    evidence: best.evidence,
    operations: best.operations,
    insertionCount: best.insertionCount,
    deletionCount: best.deletionCount,
    substitutionCount: best.substitutionCount,
  })
}
