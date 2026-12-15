import { TranscriptLifecycle } from './transcriptLifecycle'
import { matchTranscript, tokenizeTranscript } from './sequenceMatcher'
import type {
  AlignmentDiagnostics,
  AlignmentOptions,
  AlignmentState,
  MatchResult,
  ScriptDocument,
  TranscriptEvent,
  TranscriptLifecycleUpdate,
} from './types'

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child)
  }
  return value
}

const defaults = { windowBack: 24, windowForward: 64, tentativeConfidence: 0.3, commitConfidence: 0.62, backwardResyncConfidence: 0.85 } as const
const BACKWARD_PARAGRAPH_WINDOW = 96
const SMALL_SKIP = 3
const LARGE_SKIP = 12
const SEQUENCE_GAP_TIMEOUT_MS = 500

function exactRun(evidence: MatchResult['evidence'], start: number): number {
  const first = evidence[start]
  let length = 0
  for (let i = start; i < evidence.length; i += 1) {
    const item = evidence[i]
    if (item.operation !== 'match' || item.scriptTokenIndex !== first.scriptTokenIndex + length ||
      item.transcriptWordIndex !== first.transcriptWordIndex + length) break
    length += 1
  }
  return length
}

function forwardEvidence(match: MatchResult, cursor: number): 'supported' | 'unsupported' | 'provisional' {
  let result: 'supported' | 'provisional' = 'supported'
  for (let i = 0; i < match.evidence.length; i += 1) {
    const item = match.evidence[i]
    if (item.operation !== 'match' || item.scriptTokenIndex < cursor) continue
    const gap = item.scriptTokenIndex - cursor
    const required = gap <= SMALL_SKIP ? 1 : gap <= LARGE_SKIP ? 2 : gap <= 48 ? 3 : 4
    const run = required === 1 ? 1 : exactRun(match.evidence, i)
    if (run < required) return 'unsupported'
    if (gap > LARGE_SKIP) result = 'provisional'
    cursor = item.scriptTokenIndex + run
    i += run - 1
  }
  return match.suggestedCursor > cursor ? 'unsupported' : result
}

type InterimHypothesis = { readonly anchor: number; readonly event: TranscriptEvent; readonly match: MatchResult }
type PendingJump = { readonly cursor: number; readonly skips: readonly number[]; readonly segmentId: string }

export class AdaptiveAlignmentEngine {
  readonly lifecycle: TranscriptLifecycle
  private readonly document: ScriptDocument
  private readonly options: Required<Pick<AlignmentOptions, 'windowBack' | 'windowForward' | 'tentativeConfidence' | 'commitConfidence' | 'backwardResyncConfidence'>> & Pick<AlignmentOptions, 'fillers'>
  private state: AlignmentState
  private readonly interimHypotheses = new Map<string, InterimHypothesis>()
  private pendingJump: PendingJump | null = null
  private gapDeadline: ReturnType<typeof setTimeout> | null = null
  private needsSequenceAnchor = false
  private readonly onSequenceRecovery: AlignmentOptions['onSequenceRecovery']

  constructor(document: ScriptDocument, sessionId: string, options: AlignmentOptions = {}) {
    this.document = document
    this.lifecycle = new TranscriptLifecycle(sessionId)
    this.onSequenceRecovery = options.onSequenceRecovery
    this.options = {
      windowBack: options.windowBack ?? defaults.windowBack,
      windowForward: options.windowForward ?? defaults.windowForward,
      tentativeConfidence: options.tentativeConfidence ?? defaults.tentativeConfidence,
      commitConfidence: options.commitConfidence ?? defaults.commitConfidence,
      backwardResyncConfidence: options.backwardResyncConfidence ?? defaults.backwardResyncConfidence,
      fillers: options.fillers,
    }
    this.state = this.makeState({ status: 'idle', message: 'Waiting for transcript' })
  }

  get currentState(): AlignmentState { return this.state }

  ingest(input: unknown): AlignmentState {
    this.applyLifecycleUpdate(this.lifecycle.ingestWithoutSnapshot(input))
    return this.state
  }

  applyLifecycleUpdate(update: Omit<TranscriptLifecycleUpdate, 'snapshot'>): AlignmentState {
    const recovered = update.recoveredSequenceGap
    if (recovered) {
      this.needsSequenceAnchor = true
      this.discardTentative()
    }
    for (const event of update.emitted) this.processEvent(event)
    const sequenceGap = this.lifecycle.sequenceGap
    const recoveredSequenceGap = recovered ?? this.state.diagnostics.recoveredSequenceGap
    let { message } = this.state.diagnostics
    if (sequenceGap) message = `Waiting for transcript sequence ${sequenceGap.join('–')}`
    else if (recovered) message = `Transcript sequence gap recovered (${recovered.join('–')}); skipped words across the gap are unconfirmed`
    else if (!update.accepted && update.reason !== 'duplicate-event' && update.emitted.length === 0) {
      this.state = freeze({ ...this.state, status: 'low-confidence' })
      message = `Transcript event rejected: ${update.reason}`
    }
    this.state = freeze({ ...this.state, diagnostics: { ...this.state.diagnostics, sequenceGap, recoveredSequenceGap, message } })
    if (!sequenceGap) this.cancelPendingSequenceRecovery()
    else if (this.gapDeadline === null) {
      this.gapDeadline = setTimeout(() => {
        // Recover each remaining gap in ascending order. Each iteration drains
        // at least one event from the bounded buffer.
        while (this.lifecycle.sequenceGap) this.applyLifecycleUpdate(this.lifecycle.recoverSequenceGap(false))
        this.onSequenceRecovery?.(this.state)
      }, SEQUENCE_GAP_TIMEOUT_MS)
    }
    return this.state
  }

  cancelPendingSequenceRecovery(): void {
    if (this.gapDeadline !== null) clearTimeout(this.gapDeadline)
    this.gapDeadline = null
  }

  discardTentative(): void {
    if (!this.interimHypotheses.size && !this.pendingJump && this.state.tentativeCursor === this.state.committedCursor) return
    this.interimHypotheses.clear()
    this.pendingJump = null
    this.updateTentative('Transcript tracking is waiting for the next result')
  }

  reset(): AlignmentState {
    this.cancelPendingSequenceRecovery()
    this.lifecycle.reset()
    this.interimHypotheses.clear()
    this.pendingJump = null
    this.needsSequenceAnchor = false
    this.state = this.makeState({ status: 'reset', message: 'Alignment session reset', lastEvent: 'reset' })
    return this.state
  }

  private processEvent(event: TranscriptEvent): void {
    if (event.kind === 'retract') {
      this.interimHypotheses.delete(event.segmentId)
      this.updateTentative('Interim recognition retracted', 'retract')
      return
    }

    const previous = this.state
    const activeHypothesis = this.interimHypotheses.get(event.segmentId)
    const pendingJump = this.pendingJump
    const anchor = activeHypothesis?.anchor ?? (pendingJump ? previous.committedCursor : previous.tentativeCursor)
    const transcript = tokenizeTranscript(event.text, event.segmentId, event.revision)
    const matchAt = (cursor: number) => matchTranscript(this.document, transcript, { cursor, windowBack: this.options.windowBack, windowForward: this.options.windowForward, fillers: this.options.fillers })
    let match = matchAt(anchor)
    const recognitionConfidence = event.recognitionConfidence ?? 1
    let combinedConfidence = match.confidence * recognitionConfidence
    let corroborated: PendingJump | null = null
    if (event.kind === 'final' && pendingJump) {
      this.pendingJump = null
      if (pendingJump.segmentId !== event.segmentId) {
        const continuation = matchAt(pendingJump.cursor)
        const competingLocal = continuation.suggestedCursor !== match.suggestedCursor && !match.ambiguous &&
          combinedConfidence >= this.options.commitConfidence && forwardEvidence(match, previous.committedCursor) === 'supported' &&
          match.evidence.some((item) => item.operation === 'match')
        if (!competingLocal && !continuation.ambiguous && continuation.confidence * recognitionConfidence >= this.options.commitConfidence &&
          continuation.evidence[0]?.scriptTokenIndex === pendingJump.cursor && exactRun(continuation.evidence, 0) >= 2 &&
          forwardEvidence(continuation, pendingJump.cursor) === 'supported') {
          match = continuation
          combinedConfidence = match.confidence * recognitionConfidence
          corroborated = pendingJump
        }
      }
    }

    if (event.kind === 'final' && anchor > this.options.windowBack && (combinedConfidence < this.options.commitConfidence || match.ambiguous)) {
      const searchCenter = Math.max(0, anchor - Math.floor(BACKWARD_PARAGRAPH_WINDOW / 2) - this.options.windowBack)
      const fallback = matchTranscript(this.document, transcript, {
        cursor: searchCenter,
        windowBack: Math.floor(BACKWARD_PARAGRAPH_WINDOW / 2),
        windowForward: Math.max(1, anchor - searchCenter),
        fillers: this.options.fillers,
      })
      const fallbackExactCount = fallback.evidence.filter((item) => item.operation === 'match').length
      const fallbackCombined = fallback.confidence * recognitionConfidence
      if (!fallback.ambiguous && fallbackExactCount >= 2 && fallbackCombined >= this.options.backwardResyncConfidence && fallback.suggestedCursor < previous.committedCursor) {
        match = fallback
        combinedConfidence = fallbackCombined
      }
    }

    const hasEvidence = match.evidence.some((item) => item.operation === 'match')
    const exactScriptIndices = new Set(match.evidence.filter((item) => item.operation === 'match').map((item) => item.scriptTokenIndex))
    const gapStart = corroborated?.cursor ?? previous.committedCursor
    const forwardGap = hasEvidence && match.suggestedCursor > gapStart
      ? Array.from({ length: match.suggestedCursor - gapStart }, (_, index) => gapStart + index).filter((index) => !exactScriptIndices.has(index)) : []
    const support = forwardEvidence(match, gapStart)
    let pendingSkips: readonly number[] = this.pendingJump?.skips ?? []
    const ignoredInterimReversal = event.kind === 'interim' && match.suggestedCursor < previous.committedCursor
    let committedCursor = previous.committedCursor
    let tentativeCursor = previous.tentativeCursor
    let status: AlignmentState['status'] = event.kind === 'interim' ? 'revising' : 'tracking'
    let confirmedSkips = [...previous.confirmedSkips]
    let message = event.kind === 'interim' ? 'Interim recognition is tentative' : 'Final transcript aligned'
    const recoveredSkips = event.kind === 'final' && support === 'supported' && !match.ambiguous && combinedConfidence >= this.options.commitConfidence ? confirmedSkips.filter((index) => exactScriptIndices.has(index)) : []
    const onlySkippedRecovery = recoveredSkips.length > 0 && exactScriptIndices.size > 0 && [...exactScriptIndices].every((index) => confirmedSkips.includes(index))

    if (event.kind === 'interim') {
      this.interimHypotheses.set(event.segmentId, { anchor, event, match })
      if (match.ambiguous || support === 'unsupported') {
        tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor)
        status = 'low-confidence'
        message = match.ambiguous ? 'Interim recognition was ambiguous' : 'Interim recognition lacked evidence for a forward jump'
      } else if (combinedConfidence >= this.options.tentativeConfidence && !ignoredInterimReversal) {
        tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor)
        pendingSkips = this.pendingJump?.skips ?? forwardGap
      } else if (ignoredInterimReversal) {
        tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor)
        message = 'Ignored interim reversal below committed progress'
      } else {
        tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor)
        status = 'low-confidence'
        message = 'Interim recognition below confidence gate'
      }
    } else if (match.ambiguous) {
      this.interimHypotheses.delete(event.segmentId)
      status = 'low-confidence'; tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor); message = 'Final transcript was ambiguous and was not committed'
    } else if (support === 'unsupported') {
      this.interimHypotheses.delete(event.segmentId)
      status = 'low-confidence'
      message = 'Final transcript lacked evidence for a forward jump'
    } else if (combinedConfidence >= this.options.commitConfidence && hasEvidence) {
      this.interimHypotheses.delete(event.segmentId)
      if (support === 'provisional') {
        this.pendingJump = { cursor: match.suggestedCursor, skips: this.needsSequenceAnchor ? [] : forwardGap, segmentId: event.segmentId }
        pendingSkips = forwardGap
        status = 'revising'
        message = 'Waiting for more speech to confirm a large forward jump'
      } else if (match.suggestedCursor >= previous.committedCursor) {
        committedCursor = match.suggestedCursor
        const newSkips = this.needsSequenceAnchor ? [] : [...(corroborated?.skips ?? []), ...forwardGap]
        confirmedSkips = Array.from(new Set([...confirmedSkips.filter((index) => !exactScriptIndices.has(index)), ...newSkips])).sort((a, b) => a - b)
        if (committedCursor > previous.committedCursor) this.needsSequenceAnchor = false
        if (corroborated) message = 'Subsequent speech confirmed a large forward jump'
        else if (recoveredSkips.length) message = 'Final transcript recovered previously skipped script tokens'
      } else if (onlySkippedRecovery) {
        confirmedSkips = confirmedSkips.filter((index) => !exactScriptIndices.has(index))
        message = 'Final transcript recovered previously skipped script tokens'
      } else if (match.suggestedCursor < previous.committedCursor && combinedConfidence >= this.options.backwardResyncConfidence) {
        committedCursor = match.suggestedCursor; tentativeCursor = match.suggestedCursor; status = 'resyncing'; message = 'Final transcript resynchronized to an earlier script section'
        confirmedSkips = confirmedSkips.filter((index) => index < committedCursor && !exactScriptIndices.has(index))
      } else { status = 'low-confidence'; message = 'Backward final result did not pass resynchronization gate' }
    } else {
      this.interimHypotheses.delete(event.segmentId); status = 'low-confidence'; tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor); message = 'Final transcript below alignment confidence gate'
    }

    if (event.kind === 'final') tentativeCursor = Math.max(committedCursor, this.recomputeTentativeCursor(committedCursor))
    const diagnostics: AlignmentDiagnostics = { ...previous.diagnostics, lastEvent: event.kind, ignoredInterimReversal, pendingSkipCount: pendingSkips.length, extraSpeechCount: match.insertionCount, ambiguous: match.ambiguous, message }
    this.state = freeze({ sessionId: this.lifecycle.sessionId, scriptId: this.document.scriptId, committedCursor: Math.max(0, Math.min(this.document.tokens.length, committedCursor)), tentativeCursor: Math.max(0, Math.min(this.document.tokens.length, tentativeCursor)), pendingSkips, confirmedSkips, currentTokenIndex: this.document.tokens.length === 0 ? null : Math.min(this.document.tokens.length - 1, Math.max(0, tentativeCursor)), status, recognitionConfidence, alignmentConfidence: match.confidence, lastMatch: match, diagnostics })
  }

  private updateTentative(message: string, lastEvent = this.state.diagnostics.lastEvent): void {
    const { committedCursor } = this.state
    const tentativeCursor = this.recomputeTentativeCursor(committedCursor)
    const remaining = [...this.interimHypotheses.values()].reverse().find((hypothesis) =>
      hypothesis.match.suggestedCursor === tentativeCursor && this.canShowInterim(hypothesis, committedCursor))
    const exactIndices = new Set(remaining?.match.evidence.filter((item) => item.operation === 'match').map((item) => item.scriptTokenIndex))
    const pendingSkips = this.pendingJump?.skips ?? Array.from({ length: tentativeCursor - committedCursor }, (_, index) => committedCursor + index)
      .filter((index) => !exactIndices.has(index))
    this.state = freeze({
      ...this.state,
      tentativeCursor,
      currentTokenIndex: this.document.tokens.length ? Math.min(this.document.tokens.length - 1, tentativeCursor) : null,
      pendingSkips,
      lastMatch: remaining?.match ?? null,
      status: 'tracking',
      diagnostics: { ...this.state.diagnostics, lastEvent, pendingSkipCount: pendingSkips.length, message },
    })
  }

  private recomputeTentativeCursor(base: number): number {
    let cursor = Math.max(base, this.pendingJump?.cursor ?? base)
    for (const hypothesis of this.interimHypotheses.values()) {
      if (this.canShowInterim(hypothesis, base)) cursor = Math.max(cursor, hypothesis.match.suggestedCursor)
    }
    return cursor
  }

  private canShowInterim({ match, event }: InterimHypothesis, base: number): boolean {
    return !match.ambiguous && match.suggestedCursor >= base && forwardEvidence(match, base) !== 'unsupported' &&
      match.confidence * (event.recognitionConfidence ?? 1) >= this.options.tentativeConfidence
  }

  private makeState(partial: Partial<AlignmentDiagnostics> & { status: AlignmentState['status']; message: string }): AlignmentState {
    const diagnostics: AlignmentDiagnostics = { lastEvent: partial.lastEvent ?? null, ignoredInterimReversal: partial.ignoredInterimReversal ?? false, pendingSkipCount: partial.pendingSkipCount ?? 0, extraSpeechCount: partial.extraSpeechCount ?? 0, ambiguous: partial.ambiguous ?? false, sequenceGap: null, recoveredSequenceGap: null, message: partial.message }
    return freeze({ sessionId: this.lifecycle.sessionId, scriptId: this.document.scriptId, committedCursor: 0, tentativeCursor: 0, pendingSkips: [], confirmedSkips: [], currentTokenIndex: this.document.tokens.length ? 0 : null, status: partial.status, recognitionConfidence: 0, alignmentConfidence: 0, lastMatch: null, diagnostics })
  }
}
