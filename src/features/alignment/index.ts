export { normalizeToken } from './normalizer'
export { prepareScript } from './tokenizer'
export { tokenizeComparison } from './tokenizer'
export { AdaptiveAlignmentEngine } from './alignmentEngine'
export { matchTranscript, tokenizeTranscript } from './sequenceMatcher'
export { TranscriptEventValidationError, TranscriptLifecycle, validateTranscriptEvent } from './transcriptLifecycle'
export type {
  AlignmentDiagnostics,
  AlignmentOptions,
  AlignmentState,
  AlignmentStatus,
  MatchCandidate,
  MatchEvidence,
  MatchOperation,
  MatchResult,
  ScriptDocument,
  ScriptSpan,
  ScriptToken,
  TranscriptEvent,
  TranscriptBufferedRejection,
  TranscriptKind,
  TranscriptLifecycleSnapshot,
  TranscriptLifecycleUpdate,
  TranscriptRejectionReason,
  TranscriptSegment,
  TranscriptWord,
} from './types'
