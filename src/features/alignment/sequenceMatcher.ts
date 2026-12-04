import { normalizeToken } from './normalizer'
import type {
  MatchCandidate,
  MatchEvidence,
  MatchOperation,
  MatchResult,
  ScriptDocument,
  TranscriptWord,
} from './types'

const wordChar = /[\p{L}\p{M}\p{N}]/u
const defaultFillers = new Set(['um', 'uh', 'erm', 'hmm', 'you', 'know'])

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child)
  }
  return value
}

export function tokenizeTranscript(text: string, segmentId = 'transcript', revision = 0): readonly TranscriptWord[] {
  const words: TranscriptWord[] = []
  let offset = 0
  while (offset < text.length) {
    const point = text.codePointAt(offset)
    const character = point === undefined ? '' : String.fromCodePoint(point)
    if (!wordChar.test(character)) {
      offset += character.length
      continue
    }
    const startOffset = offset
    offset += character.length
    while (offset < text.length) {
      const nextPoint = text.codePointAt(offset)
      const next = nextPoint === undefined ? '' : String.fromCodePoint(nextPoint)
      if (!wordChar.test(next)) break
      offset += next.length
    }
    const word = text.slice(startOffset, offset)
    words.push(freeze({ segmentId, revision, index: words.length, text: word, normalized: normalizeToken(word), startOffset, endOffset: offset }))
  }
  return Object.freeze(words)
}

type Candidate = MatchCandidate & {
  suggestedCursor: number
  operations: readonly MatchOperation[]
  insertionCount: number
  deletionCount: number
  substitutionCount: number
  exactCount: number
}

function isFiller(word: TranscriptWord, fillers: ReadonlySet<string>): boolean {
  return fillers.has(word.normalized)
}

function alignCandidate(document: ScriptDocument, transcript: readonly TranscriptWord[], start: number, end: number, fillers: ReadonlySet<string>, cursor: number): Candidate {
  const script = document.tokens.slice(start, end)
  const rows = transcript.length + 1
  const columns = script.length + 1
  const costs = Array.from({ length: rows }, () => Array<number>(columns).fill(0))
  const choices = Array.from({ length: rows }, () => Array<'diag' | 'insert' | 'delete'>(columns).fill('diag'))
  const insertionCost = (word: TranscriptWord) => isFiller(word, fillers) ? 0.15 : 0.9
  const deletionCost = 0.3
  const substitutionCost = 1.25

  for (let column = 1; column < columns; column++) {
    costs[0][column] = costs[0][column - 1] + deletionCost
    choices[0][column] = 'delete'
  }
  for (let row = 1; row < rows; row++) {
    costs[row][0] = costs[row - 1][0] + insertionCost(transcript[row - 1])
    choices[row][0] = 'insert'
  }

  for (let row = 1; row < rows; row++) {
    for (let column = 1; column < columns; column++) {
      const word = transcript[row - 1]
      const token = script[column - 1]
      const diagonal = costs[row - 1][column - 1] + (word.normalized === token.normalized ? 0 : substitutionCost)
      const insert = costs[row - 1][column] + insertionCost(word)
      const deleteScript = costs[row][column - 1] + deletionCost
      const options: Array<[number, 'diag' | 'insert' | 'delete', number]> = [
        [diagonal, 'diag', 1],
        [deleteScript, 'delete', 0],
        [insert, 'insert', 2],
      ]
      options.sort((a, b) => a[0] - b[0] || a[2] - b[2])
      costs[row][column] = options[0][0]
      choices[row][column] = options[0][1]
    }
  }

  const operations: MatchOperation[] = []
  const evidence: MatchEvidence[] = []
  let row = transcript.length
  let column = script.length
  let insertionCount = 0
  let deletionCount = 0
  let substitutionCount = 0
  let exactCount = 0
  while (row > 0 || column > 0) {
    const choice = choices[row][column]
    if (choice === 'diag' && row > 0 && column > 0) {
      const transcriptIndex = row - 1
      const scriptIndex = start + column - 1
      const exact = transcript[transcriptIndex].normalized === document.tokens[scriptIndex].normalized
      const cost = exact ? 0 : substitutionCost
      operations.push({ operation: exact ? 'match' : 'substitute', transcriptWordIndex: transcriptIndex, scriptTokenIndex: scriptIndex, cost })
      if (exact) exactCount += 1
      else {
        substitutionCount += 1
        evidence.push({ transcriptWordIndex: transcriptIndex, scriptTokenIndex: scriptIndex, operation: 'substitute', cost })
      }
      if (exact) evidence.push({ transcriptWordIndex: transcriptIndex, scriptTokenIndex: scriptIndex, operation: 'match', cost })
      row -= 1
      column -= 1
    } else if (choice === 'delete' && column > 0) {
      const scriptIndex = start + column - 1
      operations.push({ operation: 'delete', transcriptWordIndex: null, scriptTokenIndex: scriptIndex, cost: deletionCost })
      deletionCount += 1
      column -= 1
    } else if (row > 0) {
      const transcriptIndex = row - 1
      const cost = insertionCost(transcript[transcriptIndex])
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
  const matchedIndices = evidence.map((item) => item.scriptTokenIndex)
  const suggestedCursor = matchedIndices.length ? Math.max(...matchedIndices) + 1 : start
  const endTokenIndex = matchedIndices.length ? Math.max(...matchedIndices) + 1 : start
  const score = costs[transcript.length][script.length] - (trailingDeletes * deletionCost) - (exactCount * 0.5) + (Math.abs(start - cursor) * 0.25)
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
  const windowBack = Math.max(1, options.windowBack ?? 24)
  const windowForward = Math.max(1, options.windowForward ?? 64)
  const fillers = new Set(options.fillers ?? [...defaultFillers])
  if (transcript.length === 0 || document.tokens.length === 0) {
    return freeze({ transcript: [...transcript], scriptRange: [cursor, cursor], suggestedCursor: cursor, score: 0, confidence: 0, ambiguous: false, candidates: [], evidence: [], operations: [], insertionCount: 0, deletionCount: 0, substitutionCount: 0 })
  }

  const firstStart = Math.max(0, cursor - windowBack)
  const lastStart = Math.min(document.tokens.length - 1, cursor + windowForward)
  const candidates: Candidate[] = []
  for (let start = firstStart; start <= lastStart; start++) {
    const end = Math.min(document.tokens.length, start + windowForward)
    candidates.push(alignCandidate(document, transcript, start, end, fillers, cursor))
  }
  candidates.sort((a, b) => a.score - b.score || b.exactCount - a.exactCount || a.startTokenIndex - b.startTokenIndex)
  const best = candidates[0]
  const second = candidates[1]
  const ambiguous = Boolean(second && Math.abs(second.score - best.score) <= 0.25 && second.exactCount === best.exactCount)
  const publicCandidates = candidates.slice(0, 3).map(({ startTokenIndex, endTokenIndex, score, confidence, evidence }) => ({ startTokenIndex, endTokenIndex, score, confidence, evidence }))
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
