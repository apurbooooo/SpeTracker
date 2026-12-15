/** All offsets are UTF-16 code-unit offsets into originalText: [startOffset, endOffset). */
export interface ScriptToken {
  readonly id: string
  readonly index: number
  readonly text: string
  readonly normalized: string
  readonly startOffset: number
  readonly endOffset: number
  readonly sentenceIndex: number
  readonly paragraphIndex: number
}

export interface ScriptSpan {
  readonly index: number
  readonly startOffset: number
  readonly endOffset: number
  readonly firstTokenIndex: number
  readonly endTokenIndex: number
}

export interface ScriptDocument {
  readonly scriptId: string
  readonly revisionId: string
  readonly originalText: string
  readonly tokens: readonly ScriptToken[]
  readonly sentences: readonly ScriptSpan[]
  readonly paragraphs: readonly ScriptSpan[]
}

export type TranscriptKind = 'interim' | 'final' | 'retract'

export interface TranscriptEvent {
  readonly sessionId: string
  readonly segmentId: string
  readonly revision: number
  readonly kind: TranscriptKind
  readonly text: string
  readonly language?: string
  readonly provider?: string
  readonly providerTimestampMs?: number
  readonly receiveSequence?: number
  readonly recognitionConfidence?: number
}

export interface TranscriptLifecycleUpdate {
  readonly accepted: boolean
  readonly reason: TranscriptRejectionReason | 'accepted'
  readonly emitted: readonly TranscriptEvent[]
  readonly rejectedBuffered: readonly TranscriptBufferedRejection[]
  readonly bufferedCount: number
  readonly sequenceGap: readonly [number, number] | null
  readonly recoveredSequenceGap: readonly [number, number] | null
  readonly snapshot: TranscriptLifecycleSnapshot
}

export type TranscriptRejectionReason =
  | 'invalid-event'
  | 'session-mismatch'
  | 'duplicate-event'
  | 'sequence-collision'
  | 'revision-conflict'
  | 'stale-revision'
  | 'sealed-segment'
  | 'sequence-regression'

export interface TranscriptLifecycleSnapshot {
  readonly sessionId: string
  readonly expectedReceiveSequence: number | null
  readonly sealedSegmentIds: readonly string[]
  readonly segments: readonly TranscriptSegment[]
  readonly bufferedCount: number
  readonly sequenceGap: readonly [number, number] | null
}

export interface TranscriptBufferedRejection {
  readonly receiveSequence: number
  readonly segmentId: string
  readonly revision: number
  readonly reason: 'duplicate-event' | 'stale-revision' | 'sealed-segment' | 'revision-conflict'
}

export interface TranscriptSegment {
  readonly sessionId: string
  readonly segmentId: string
  readonly revision: number
  readonly kind: TranscriptKind
  readonly text: string
  readonly language?: string
  readonly provider?: string
  readonly providerTimestampMs?: number
  readonly receiveSequence?: number
  readonly recognitionConfidence?: number
}

export type TranscriptOperation = 'match' | 'substitute' | 'insert' | 'delete'

export interface TranscriptWord {
  readonly segmentId: string
  readonly revision: number
  readonly index: number
  readonly text: string
  readonly normalized: string
  readonly startOffset: number
  readonly endOffset: number
}

export interface MatchEvidence {
  readonly transcriptWordIndex: number
  readonly scriptTokenIndex: number
  readonly operation: 'match' | 'substitute'
  readonly cost: number
}

export interface MatchOperation {
  readonly operation: TranscriptOperation
  readonly transcriptWordIndex: number | null
  readonly scriptTokenIndex: number | null
  readonly cost: number
}

export interface MatchCandidate {
  readonly startTokenIndex: number
  readonly endTokenIndex: number
  readonly score: number
  readonly confidence: number
  readonly evidence: readonly MatchEvidence[]
}

export interface MatchResult {
  readonly transcript: readonly TranscriptWord[]
  readonly scriptRange: readonly [number, number]
  readonly suggestedCursor: number
  readonly score: number
  readonly confidence: number
  readonly ambiguous: boolean
  readonly candidates: readonly MatchCandidate[]
  readonly evidence: readonly MatchEvidence[]
  readonly operations: readonly MatchOperation[]
  readonly insertionCount: number
  readonly deletionCount: number
  readonly substitutionCount: number
}

export type AlignmentStatus = 'idle' | 'tracking' | 'revising' | 'resyncing' | 'low-confidence' | 'reset'

export interface AlignmentDiagnostics {
  readonly lastEvent: 'interim' | 'final' | 'retract' | 'reset' | null
  readonly ignoredInterimReversal: boolean
  readonly pendingSkipCount: number
  readonly extraSpeechCount: number
  readonly ambiguous: boolean
  readonly sequenceGap: readonly [number, number] | null
  readonly recoveredSequenceGap: readonly [number, number] | null
  readonly message: string
}

export interface AlignmentState {
  readonly sessionId: string
  readonly scriptId: string
  readonly committedCursor: number
  readonly tentativeCursor: number
  readonly pendingSkips: readonly number[]
  readonly confirmedSkips: readonly number[]
  readonly currentTokenIndex: number | null
  readonly status: AlignmentStatus
  readonly recognitionConfidence: number
  readonly alignmentConfidence: number
  readonly lastMatch: MatchResult | null
  readonly diagnostics: AlignmentDiagnostics
}

export interface AlignmentOptions {
  readonly windowBack?: number
  readonly windowForward?: number
  readonly tentativeConfidence?: number
  readonly commitConfidence?: number
  readonly backwardResyncConfidence?: number
  readonly fillers?: readonly string[]
  readonly onSequenceRecovery?: (state: AlignmentState) => void
}
