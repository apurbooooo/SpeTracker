# SpeTracker alignment contracts (Phase 2B–2E)

The alignment feature is pure TypeScript. It has no React, browser, microphone, speech-recognition provider, storage, or network dependency. Phase 2 stops at the provider-neutral transcript boundary; wiring an ASR provider or presentation UI remains out of scope.

## Transcript lifecycle

`TranscriptEvent` carries the provider-neutral session and segment identity, monotonically increasing segment `revision`, raw `text`, `interim`/`final`/`retract` kind, optional provider metadata, optional recognition confidence, and an optional zero-based `receiveSequence`.

`validateTranscriptEvent` rejects malformed identities, revisions, kinds, timestamps, and unsafe sequence numbers. Non-finite numeric confidence is treated as missing metadata. The lifecycle replaces interim revisions, seals finals, and deduplicates results. A repeated event in a new sequence slot consumes that slot without re-emitting the transcript. Each buffered event is checked against the latest segment state as the buffer drains, with rejections returned as `rejectedBuffered`.

Sequenced events wait for the next expected sequence. The lifecycle recovers at 32 pending events, and the engine recovers after 500 ms even if no more events arrive. Recovery advances to the earliest buffered sequence, reports the missing range, and processes all available contiguous events in order. At the timeout, each remaining gap is handled in ascending order. An arrival after its slot was recovered is rejected as a sequence regression. Unsequenced events still apply in arrival order. The engine drops obsolete tentative evidence at each discontinuity and leaves skipped positions unconfirmed until the first subsequent forward commit reestablishes continuity. The latest recovered range remains in diagnostics until Reset.

Lifecycle outputs and snapshots are immutable. Validated events are frozen once and snapshots use immutable containers without repeatedly sorting or recursively freezing the complete segment history. Full snapshots still materialize the retained segment list, so memory is not bounded by an eviction policy; the implementation does not silently discard events. The lifecycle does not interpret provider-specific payloads and never calls an ASR service.

## Deterministic matcher

`tokenizeTranscript` preserves each transcript word's raw text and UTF-16 offsets. `matchTranscript` evaluates only a bounded script window around the supplied cursor. Its weighted dynamic program distinguishes exact matches, substitutions, transcript insertions (extra speech), and script deletions (skips). Fillers have a lower insertion cost, while exact evidence is preferred during deterministic ranking. Trailing unspoken script tokens do not lower the confidence of an otherwise complete local match.

A transcript beyond the forward window is tokenized once and divided into balanced chunks. The default maximum chunk size is 48 words, or three quarters of a smaller configured forward window. The chunks are disjoint. The first searches from the event's usual anchor and each subsequent search begins at or ahead of the preceding chunk's proposed cursor. This prevents overlap in aligned script positions and leaves room for local omissions. The matcher translates chunk-local transcript indices back to segment indices, preserves original UTF-16 offsets, and keeps absolute script-token indices throughout. Candidate details for a long segment describe the last evaluated chunk.

Each chunk uses the same ambiguity check as a short result. The aggregate uses the lowest chunk confidence. An ambiguous chunk or a chunk without any exact support invalidates the chain, and the engine applies the confidence gate to the complete segment before committing any cursor or skip changes.

The result exposes a suggested cursor, script range, immutable operations, immutable evidence mapping, counts, ranked candidates, and an explicit `ambiguous` flag when equally plausible repeated matches are close in score. The default filler set contains hesitation markers only (`um`, `uh`, `erm`, and `hmm`); ordinary lexical words such as `you` and `know` are not fillers unless a caller explicitly configures them. No transcript word is fabricated and no unbounded global search is performed.

`confidence` is alignment confidence only: exact evidence contributes positively, substitutions are materially worse, and insertions/deletions reduce confidence. It must be kept separate from the event's recognition confidence.

## Adaptive engine

`AdaptiveAlignmentEngine` combines lifecycle and matching while maintaining immutable `AlignmentState`:

- `tentativeCursor` may move on an interim result after the tentative confidence gate.
- `committedCursor` advances only on a final result with evidence and combined confidence (`alignment confidence × recognition confidence`) above the commit gate.
- Interim backward movement is ignored; final backward movement requires the stronger resynchronization gate.
- A gap of up to three tokens can advance on a qualifying exact match. Gaps of 4–12 need two consecutive exact matches. A gap of 13–48 needs three, and a larger gap needs four. For gaps above 12, a qualifying final only proposes a jump. A separate final must match at least two consecutive tokens starting at the proposed cursor, pass confidence and ambiguity gates, and have no qualifying competing local match before the cursor and skipped tokens commit.
- Extra transcript words are counted separately in diagnostics and never become script tokens.
- Recognition and alignment confidence remain separate state fields.

A low-confidence or ambiguous result does not permanently commit uncertain progress. `reset()` clears cursors, skips, diagnostics, and the last match without changing the prepared script. The engine reports explicit status values (`idle`, `tracking`, `revising`, `resyncing`, `low-confidence`, and `reset`) and diagnostic flags for reversal, skips, extra speech, and ambiguity.

## Boundaries and limitations

The matcher uses deterministic local token comparisons and cannot resolve every repeated phrase or omission beyond its search window. A provider integration must supply stable session/segment identities and zero-based receive sequences if ordered recovery is required. Phase 3 features—including microphone capture, ASR integration, UI wiring, and demo-engine replacement—are intentionally not included.

Run `npm test` for the Phase 1 and Phase 2 regression suites, `npm run build` for the production build, and `npm run benchmark` for the measured matcher/lifecycle benchmark conditions and results.
