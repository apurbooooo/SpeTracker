# SpeTracker

SpeTracker is a real-time, adaptive teleprompter built with React, TypeScript, and Vite. A presenter prepares a script locally, starts a live presentation session (where supported by the browser), and the application tracks spoken progress against the script using a provider-independent alignment engine—highlighting spoken words, the current reading position, upcoming words, and confirmed skips while tolerating hesitations, repetitions, extra speech, and backward restarts.

## Existing features

- **Multi-view frontend workspace**: Landing page (`/`), workspace overview (`/dashboard`), distraction-free script editor (`/editor`), presentation studio (`/studio`), session summary (`/summary`), settings (`/settings`), and about page (`/about`).
- **Local persistence**: Scripts, drafts, and user preferences are stored locally in `localStorage` (`src/lib/storage.ts`, `src/lib/scriptWorkspace.ts`).
- **Presentation Studio**: Fullscreen-oriented reading surface with adjustable font size, light/dark themes, high-contrast mode, reduced-motion support, active listening timer, live transcript preview, and explicit `Start listening`, `Pause`, `Resume`, `Stop`, and `End session` controls.
- **No-microphone demo fallback**: A clearly labeled timed demo mode in the Studio (`src/lib/demoEngine.ts`, `src/features/presentation/studioModel.ts`) that advances at a configurable reading pace without requesting microphone permission.

## Architecture

### Phase 2 — Adaptive alignment engine (`src/features/alignment/`)

Pure TypeScript with no React, browser, microphone, storage, or network dependencies:

- **Tokenizer & normalizer** (`tokenizer.ts`, `normalizer.ts`): Preserves exact UTF-16 source offsets for UI rendering while normalizing comparison forms (including contractions, hyphenated compounds, decimals, and Unicode/Bengali script boundaries). Note: Unicode tokenization does not provide speech recognition for Bengali.
- **Transcript lifecycle** (`transcriptLifecycle.ts`): Validates provider-neutral `TranscriptEvent` inputs, tracks monotonic segment revisions, seals finalized segments, supports interim retraction, and buffers out-of-order sequenced events with explicit gap detection and recovery.
- **Deterministic local matcher** (`sequenceMatcher.ts`): Bounded weighted dynamic-programming matcher around the current cursor distinguishing exact matches, substitutions, extra speech (insertions), filler hesitations (`um`, `uh`, `erm`, `hmm`), and skipped script tokens (deletions), with positional ambiguity detection.
- **Adaptive engine** (`alignmentEngine.ts`): Maintains immutable `AlignmentState` separating `tentativeCursor` (from interim hypotheses) and `committedCursor` (from qualifying high-confidence, non-ambiguous finals), tracking `pendingSkips` / `confirmedSkips`, skip recovery on exact matches, and backward resynchronization.

### Phase 3 — Speech recognition integration (`src/features/speech/`, `src/features/presentation/`)

- **`SpeechProvider` contract** (`src/features/speech/types.ts`): Provider-independent interface (`support`, `start(handlers, options)`, `stop()`, `abort()`) decoupling recognition engines from transcript adaptation and alignment.
- **`BrowserSpeechProvider`** (`src/features/speech/browserSpeechProvider.ts`): Feature-detects `SpeechRecognition` / `webkitSpeechRecognition`, configures recognition language (`lang`), serializes recognizer runs with run-ID and stale-callback fencing, handles startup/stop/abort errors safely, and never requests microphone access on load.
- **`TranscriptAdapter`** (`src/features/speech/transcriptAdapter.ts`): Converts `ProviderSpeechEvent`s into provider-neutral `TranscriptEvent`s with run-scoped segment IDs, monotonic revisions, duplicate suppression, language metadata, and receive sequences.
- **`PresentationSessionController` & `usePresentationSession`** (`src/features/presentation/usePresentationSession.ts`): Coordinates one prepared script, `AdaptiveAlignmentEngine`, `TranscriptAdapter`, and `SpeechProvider` with active-listening timing, generation fencing, and bounded graceful finish.

## Browser compatibility

- **Speech recognition requires the Web Speech API** (`SpeechRecognition` or `webkitSpeechRecognition`), exposed mainly in Chromium-based browsers (Chrome, Edge) depending on OS, permissions, and browser vendor service availability.
- **Firefox (especially on Linux) and environments without the Web Speech API** receive a truthful unsupported-browser state (`status: 'unsupported'`) and can use the **no-microphone demo fallback** and script editing features.
- Live browser speech recognition may transmit microphone audio to a browser/vendor remote recognition service. SpeTracker itself does not record, store, or upload raw audio.

## Installation and development

Requirements: Node.js 20+ and npm.

```bash
npm install
npm run dev
```

Vite serves the app at `http://localhost:3000`.

### Production build

```bash
npm run build
npm run preview
```

Static assets are output to `dist/` for client-side routes (`/`, `/dashboard`, `/editor`, `/studio`, `/summary`, `/settings`, `/about`).

## Testing and verification

```bash
npm test
npx tsc -b --pretty false
npm run build
npm run benchmark
git diff --check
```

`npm test` runs deterministic Node tests (with mocked speech providers and fake recognizers):

- `tests/phase1.test.mjs` — storage, workspace drafts, script validation
- `tests/alignment/tokenizer.test.mjs` — tokenization, offsets, normalization, spans
- `tests/alignment/transcriptLifecycle.test.mjs` — event validation, sealing, buffering, out-of-order recovery
- `tests/alignment/sequenceMatcher.test.mjs` — DP matching, fillers, skips, ambiguity
- `tests/alignment/alignmentEngine.test.mjs` — confidence gates, skip recovery, resynchronization
- `tests/phase3.test.mjs` — `TranscriptAdapter`, support detection, `FakeSpeechProvider`
- `tests/phase3.lifecycle.test.mjs` — controller lifecycle, pause/resume, stale-callback fencing, graceful stop
- `tests/phase3-reliability.test.mjs` — interim/final corrections, distant anchors, concurrency, timeout cleanup

## Current limitations

- **No offline/on-device ASR is bundled yet**: Live speech relies on the browser's Web Speech API fallback. See [docs/engineering-audit.md](docs/engineering-audit.md) for the Sherpa-ONNX WebAssembly feasibility study and integration proposal.
- **No real-microphone accuracy validation in CI**: Automated tests use deterministic mocked providers/recognizers and synthetic transcripts. Real-world microphone accuracy, Word Error Rate (WER), and vendor service latency vary by microphone, room acoustics, accent, and browser.
- **English is the active target**: Recognition language is configurable (default `en-US`), while Bengali and mixed Bengali-English ASR are **not** implemented or validated (tokenizer Unicode support alone does not provide Bengali speech recognition).
- **Unbounded session event history**: `TranscriptLifecycle` intentionally retains segment history across a session to preserve event/sequence invariants; very long multi-hour sessions have not been browser-profiled for memory ceiling.
