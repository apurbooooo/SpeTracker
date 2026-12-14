import { TranscriptLifecycle } from './transcriptLifecycle'
import { matchTranscript } from './sequenceMatcher'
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

type InterimHypothesis = { readonly anchor: number; readonly event: TranscriptEvent; readonly match: MatchResult }

export class AdaptiveAlignmentEngine {
  readonly lifecycle: TranscriptLifecycle
  private readonly document: ScriptDocument
  private readonly options: Required<Pick<AlignmentOptions, 'windowBack' | 'windowForward' | 'tentativeConfidence' | 'commitConfidence' | 'backwardResyncConfidence'>> & Pick<AlignmentOptions, 'fillers'>
  private state: AlignmentState
  private readonly interimHypotheses = new Map<string, InterimHypothesis>()

  constructor(document: ScriptDocument, sessionId: string, options: AlignmentOptions = {}) {
    this.document = document
    this.lifecycle = new TranscriptLifecycle(sessionId)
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
    const update = this.lifecycle.ingestWithoutSnapshot(input)
    for (const event of update.emitted) this.processEvent(event)
    if (!update.accepted && update.reason !== 'duplicate-event' && update.emitted.length === 0) {
      this.state = freeze({ ...this.state, status: 'low-confidence', diagnostics: { ...this.state.diagnostics, message: `Transcript event rejected: ${update.reason}` } })
    }
    return this.state
  }

  applyLifecycleUpdate(update: TranscriptLifecycleUpdate): AlignmentState {
    for (const event of update.emitted) this.processEvent(event)
    return this.state
  }

  reset(): AlignmentState {
    this.lifecycle.reset()
    this.interimHypotheses.clear()
    this.state = this.makeState({ status: 'reset', message: 'Alignment session reset', lastEvent: 'reset' })
    return this.state
  }

  private processEvent(event: TranscriptEvent): void {
    if (event.kind === 'retract') {
      this.interimHypotheses.delete(event.segmentId)
      const remaining = this.lifecycle.latestInterimSegment()
      this.state = freeze({ ...this.state, tentativeCursor: this.state.committedCursor, currentTokenIndex: this.document.tokens.length ? Math.min(this.document.tokens.length - 1, this.state.committedCursor) : null, pendingSkips: [], lastMatch: null, status: 'tracking', diagnostics: { ...this.state.diagnostics, lastEvent: 'retract', pendingSkipCount: 0, message: 'Interim recognition retracted' } })
      if (remaining) this.processEvent(remaining)
      return
    }

    const previous = this.state
    const activeHypothesis = this.interimHypotheses.get(event.segmentId)
    const anchor = activeHypothesis?.anchor ?? previous.tentativeCursor
    let match = matchTranscript(this.document, event.text, { cursor: anchor, windowBack: this.options.windowBack, windowForward: this.options.windowForward, fillers: this.options.fillers })
    const recognitionConfidence = event.recognitionConfidence ?? 1
    let combinedConfidence = match.confidence * recognitionConfidence

    if (event.kind === 'final' && anchor > this.options.windowBack && (combinedConfidence < this.options.commitConfidence || match.ambiguous)) {
      const searchCenter = Math.max(0, anchor - Math.floor(BACKWARD_PARAGRAPH_WINDOW / 2) - this.options.windowBack)
      const fallback = matchTranscript(this.document, event.text, {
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

    const hasEvidence = match.evidence.length > 0
    const exactScriptIndices = new Set(match.evidence.filter((item) => item.operation === 'match').map((item) => item.scriptTokenIndex))
    const forwardGap = hasEvidence && match.suggestedCursor > previous.committedCursor
      ? Array.from({ length: match.suggestedCursor - previous.committedCursor }, (_, index) => previous.committedCursor + index).filter((index) => !exactScriptIndices.has(index)) : []
    const pendingSkips = event.kind === 'interim' ? forwardGap : []
    const ignoredInterimReversal = event.kind === 'interim' && match.suggestedCursor < previous.committedCursor
    let committedCursor = previous.committedCursor
    let tentativeCursor = previous.tentativeCursor
    let status: AlignmentState['status'] = event.kind === 'interim' ? 'revising' : 'tracking'
    let confirmedSkips = [...previous.confirmedSkips]
    let message = event.kind === 'interim' ? 'Interim recognition is tentative' : 'Final transcript aligned'
    const recoveredSkips = event.kind === 'final' && !match.ambiguous && combinedConfidence >= this.options.commitConfidence ? confirmedSkips.filter((index) => exactScriptIndices.has(index)) : []
    const onlySkippedRecovery = recoveredSkips.length > 0 && exactScriptIndices.size > 0 && [...exactScriptIndices].every((index) => confirmedSkips.includes(index))

    if (event.kind === 'interim') {
      this.interimHypotheses.set(event.segmentId, { anchor, event, match })
      if (match.ambiguous) {
        tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor)
        status = 'low-confidence'
        message = 'Interim recognition was ambiguous'
      } else if (combinedConfidence >= this.options.tentativeConfidence && !ignoredInterimReversal) {
        tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor)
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
    } else if (combinedConfidence >= this.options.commitConfidence && hasEvidence) {
      this.interimHypotheses.delete(event.segmentId)
      if (recoveredSkips.length > 0 && (match.suggestedCursor >= previous.committedCursor || onlySkippedRecovery)) {
        confirmedSkips = confirmedSkips.filter((index) => !recoveredSkips.includes(index)); message = 'Final transcript recovered previously skipped script tokens'
        if (match.suggestedCursor >= previous.committedCursor) { committedCursor = match.suggestedCursor; tentativeCursor = Math.max(previous.tentativeCursor, match.suggestedCursor) }
      } else if (match.suggestedCursor < previous.committedCursor && combinedConfidence >= this.options.backwardResyncConfidence) {
        committedCursor = match.suggestedCursor; tentativeCursor = match.suggestedCursor; status = 'resyncing'; message = 'Final transcript resynchronized to an earlier script section'
        confirmedSkips = confirmedSkips.filter((index) => index < committedCursor && !exactScriptIndices.has(index))
      } else if (match.suggestedCursor >= previous.committedCursor) {
        committedCursor = match.suggestedCursor; tentativeCursor = Math.max(previous.tentativeCursor, match.suggestedCursor); confirmedSkips = Array.from(new Set([...confirmedSkips, ...forwardGap])).sort((a, b) => a - b)
      } else { status = 'low-confidence'; message = 'Backward final result did not pass resynchronization gate' }
    } else {
      this.interimHypotheses.delete(event.segmentId); status = 'low-confidence'; tentativeCursor = this.recomputeTentativeCursor(previous.committedCursor); message = 'Final transcript below alignment confidence gate'
    }

    if (event.kind === 'final') tentativeCursor = Math.max(committedCursor, this.recomputeTentativeCursor(committedCursor))
    const diagnostics: AlignmentDiagnostics = { lastEvent: event.kind, ignoredInterimReversal, pendingSkipCount: pendingSkips.length, extraSpeechCount: match.insertionCount, ambiguous: match.ambiguous, message }
    this.state = freeze({ sessionId: this.lifecycle.sessionId, scriptId: this.document.scriptId, committedCursor: Math.max(0, Math.min(this.document.tokens.length, committedCursor)), tentativeCursor: Math.max(0, Math.min(this.document.tokens.length, tentativeCursor)), pendingSkips, confirmedSkips, currentTokenIndex: this.document.tokens.length === 0 ? null : Math.min(this.document.tokens.length - 1, Math.max(0, tentativeCursor)), status, recognitionConfidence, alignmentConfidence: match.confidence, lastMatch: match, diagnostics })
  }

  private recomputeTentativeCursor(base: number): number {
    let cursor = base
    for (const hypothesis of this.interimHypotheses.values()) {
      const { match, event } = hypothesis
      if (!match.ambiguous && match.confidence * (event.recognitionConfidence ?? 1) >= this.options.tentativeConfidence && match.suggestedCursor >= base) cursor = Math.max(cursor, match.suggestedCursor)
    }
    return cursor
  }

  private makeState(partial: Partial<AlignmentDiagnostics> & { status: AlignmentState['status']; message: string }): AlignmentState {
    const diagnostics: AlignmentDiagnostics = { lastEvent: partial.lastEvent ?? null, ignoredInterimReversal: partial.ignoredInterimReversal ?? false, pendingSkipCount: partial.pendingSkipCount ?? 0, extraSpeechCount: partial.extraSpeechCount ?? 0, ambiguous: partial.ambiguous ?? false, message: partial.message }
    return freeze({ sessionId: this.lifecycle.sessionId, scriptId: this.document.scriptId, committedCursor: 0, tentativeCursor: 0, pendingSkips: [], confirmedSkips: [], currentTokenIndex: this.document.tokens.length ? 0 : null, status: partial.status, recognitionConfidence: 0, alignmentConfidence: 0, lastMatch: null, diagnostics })
  }
}
