# SpeTracker alignment contracts (Phase 2B–2E)

The alignment feature is pure TypeScript. It has no React, browser, microphone, speech-recognition provider, storage, or network dependency. Phase 2 stops at the provider-neutral transcript boundary; wiring an ASR provider or presentation UI remains out of scope.

## Transcript lifecycle

`TranscriptEvent` carries the provider-neutral session and segment identity, monotonically increasing segment `revision`, raw `text`, `interim`/`final` kind, optional provider metadata, optional recognition confidence, and an optional zero-based `receiveSequence`.

`validateTranscriptEvent` rejects malformed identities, revisions, kinds, timestamps, sequence numbers, and confidence values. `TranscriptLifecycle` preserves raw text and metadata, replaces newer interim revisions for a segment, seals a segment on a final event, and rejects stale, duplicate, cross-session, post-final, receive-sequence-regressing, and same-sequence collision events. Sequenced events are buffered until the next expected sequence; `sequenceGap` reports missing ranges, and `recoverSequenceGap()` explicitly advances to the earliest buffered event. Every buffered event is revalidated against the latest applied segment state while draining. Rejected buffered events are returned as `rejectedBuffered` diagnostics rather than silently discarded. `reset()` clears all lifecycle state while retaining the session identity. Unsequenced events are accepted in arrival order and do not participate in gap tracking.

Lifecycle outputs and snapshots are immutable. Validated events are frozen once and snapshots use immutable containers without repeatedly sorting or recursively freezing the complete segment history. Full snapshots still materialize the retained segment list, so memory is not bounded by an eviction policy; the implementation does not silently discard events. The lifecycle does not interpret provider-specific payloads and never calls an ASR service.

## Deterministic matcher

`tokenizeTranscript` preserves each transcript word's raw text and UTF-16 offsets. `matchTranscript` evaluates only a bounded script window around the supplied cursor. Its weighted dynamic program distinguishes exact matches, substitutions, transcript insertions (extra speech), and script deletions (skips). Fillers have a lower insertion cost, while exact evidence is preferred during deterministic ranking. Trailing unspoken script tokens do not lower the confidence of an otherwise complete local match.

The result exposes a suggested cursor, script range, immutable operations, immutable evidence mapping, counts, ranked candidates, and an explicit `ambiguous` flag when equally plausible repeated matches are close in score. The default filler set contains hesitation markers only (`um`, `uh`, `erm`, and `hmm`); ordinary lexical words such as `you` and `know` are not fillers unless a caller explicitly configures them. No transcript word is fabricated and no unbounded global search is performed.

`confidence` is alignment confidence only: exact evidence contributes positively, substitutions are materially worse, and insertions/deletions reduce confidence. It must be kept separate from the event's recognition confidence.

## Adaptive engine

`AdaptiveAlignmentEngine` combines lifecycle and matching while maintaining immutable `AlignmentState`:

- `tentativeCursor` may move on an interim result after the tentative confidence gate.
- `committedCursor` advances only on a final result with evidence and combined confidence (`alignment confidence × recognition confidence`) above the commit gate.
- Interim backward movement is ignored; final backward movement requires the stronger resynchronization gate.
- Forward gaps are exposed as `pendingSkips` for interim results and become `confirmedSkips` only when a qualifying final commits them.
- Extra transcript words are counted separately in diagnostics and never become script tokens.
- Recognition and alignment confidence remain separate state fields.

A low-confidence or ambiguous result does not permanently commit uncertain progress. `reset()` clears cursors, skips, diagnostics, and the last match without changing the prepared script. The engine reports explicit status values (`idle`, `tracking`, `revising`, `resyncing`, `low-confidence`, and `reset`) and diagnostic flags for reversal, skips, extra speech, and ambiguity.

## Boundaries and limitations

The matcher is intentionally local and deterministic rather than a semantic or phonetic recognizer. It does not infer synonyms, pronunciation variants, speaker identity, timing, or sentence meaning. A provider integration must supply stable session/segment identities and zero-based receive sequences if ordered recovery is required. Phase 3 features—including microphone capture, ASR integration, UI wiring, and demo-engine replacement—are intentionally not included.

Run `npm test` for the Phase 1 and Phase 2 regression suites, `npm run build` for the production build, and `npm run benchmark` for the measured matcher/lifecycle benchmark conditions and results.
