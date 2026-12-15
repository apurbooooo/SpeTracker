# SpeTracker Phase 3 — real-time speech tracking

Phase 3 connects the Phase 2 adaptive alignment engine to an explicit, browser-provided speech-recognition session. The alignment engine owns live script position. The timed demo has a separate cursor and never starts recognition.

## Architecture and data flow

`BrowserSpeechProvider` feature-detects `SpeechRecognition` / `webkitSpeechRecognition`, starts recognition on explicit user activation and manages native start and shutdown, and converts browser callbacks to provider events. Each recognizer instance has a run ID. `TranscriptAdapter` combines that ID with the browser result index, retaining monotonically increasing revisions and a receive sequence within one presentation session. `PresentationSessionController` owns one prepared script, one Phase 2 `AdaptiveAlignmentEngine`, one adapter, and one provider. `usePresentationSession` exposes its immutable snapshot and ScriptDocument to the Studio UI.

```text
Browser microphone / SpeechRecognition
  -> BrowserSpeechProvider
  -> ProviderSpeechEvent
  -> TranscriptAdapter
  -> Phase 2 TranscriptLifecycle
  -> Phase 2 AdaptiveAlignmentEngine
  -> PresentationSessionSnapshot
  -> Presentation Studio
```

## Provider contract

A provider implements `SpeechProvider`: `support`, `start(handlers)`, `stop()`, and `abort()`. The optional `stop(graceMs)` argument specifies the graceful stop window. An asynchronous `abort()` returns a promise that settles when its bounded shutdown completes, or rejects when shutdown cannot be confirmed. It emits interim/final text with a provider result index and optional recognition confidence. Providers do not match script text. A future cloud, native, or on-device provider can implement this contract without changing Phase 2 or the Studio.

## Transcript adapter behavior

The adapter trims ordinary hypotheses, assigns `browser-RUN-result-N` segment IDs, increments revisions when a result changes or transitions interim-to-final, suppresses unchanged duplicates, and assigns monotonically increasing receive sequences. A disappearing interim result emits a `retract` event with empty text. The Phase 2 lifecycle removes only unfinalized interim segments; finalized segments cannot be retracted. The alignment engine returns its tentative cursor to committed progress, then reevaluates any remaining interim hypothesis. Recognition confidence remains separate from alignment confidence.

## Session lifecycle

Start, Resume, and automatic reconnect retain committed alignment and accumulated active time. Reset or a new presentation session clears progress. The transcript adapter keeps sequence numbers across restarts and scopes result indices to each recognizer run. Pause and Stop fence transcript callbacks immediately and ask the browser to stop. If the browser gives no `onend` within one second, SpeTracker calls `abort` and allows up to another 350 ms for that callback. Browser starts are serialized through shutdown. A failed abort leaves shutdown unconfirmed and blocks a replacement until the old run ends. Reset and disposal cancel pending starts and retries and request abort immediately.

Unexpected termination and recoverable `no-speech` or `network` errors reconnect up to five times. The delays are 500 ms, 1 s, 2 s, 4 s, and 4 s after the previous run releases. New recognition activity resets the retry count. Permission and language errors require manual Start. The session snapshot distinguishes reconnecting, stopping, and unconfirmed shutdown from listening, and counts elapsed time only while listening.

End session keeps its explicit graceful finish. It accepts a final result from a live run during its 1.2-second stop window, then requests bounded abort if needed and returns the summary snapshot. A session already paused or stopped stays fenced while finishing.

## Permission, privacy, and errors

SpeTracker never requests microphone permission on application load or when opening the Studio. Live speech requires an explicit activation and microphone permission. The app does not record, store, or directly upload raw audio. Browser recognition may send audio to a browser/vendor service; local or offline processing is not guaranteed. The Studio discloses this before Start. Permission denial, missing microphone, service errors, unexpected termination, and unsupported browsers are surfaced in the Studio.

## Browser compatibility

The implementation performs runtime feature detection and does not fake recognition when the API is absent. The current target browser is Firefox on Linux; Firefox commonly does not expose the Web Speech recognition API, so Firefox receives a truthful unsupported-browser state. Chromium-family browsers may expose the prefixed or unprefixed API, but actual availability depends on browser version, platform, permissions, and service configuration. Automated tests use fake recognizers/providers and never require a physical microphone.

## Testing

Run:

```sh
npm test
node tests/phase3.test.mjs
node tests/phase3.lifecycle.test.mjs
node tests/phase3-reliability.test.mjs
npx tsc -b --pretty false
npm run build
git diff --check
```

The Phase 3 tests cover adapter revisions, run-scoped IDs, duplicate prevention, interim retraction, controllable recognizer callbacks, pause/resume, stale-callback fencing, graceful stop, errors, timers, unsupported browsers, and source-offset Studio rendering. The reliability suite additionally covers shared comparison tokenization, interim/final corrections, distant corrections, multiple interim segments, recognizer replacement timeouts, stop/abort exceptions, and graceful finish final-event preservation. Phase 1 and Phase 2 suites remain in `npm test`. Mocked tests do not establish real microphone functionality.

## Known limitations and future provider integration points

Recognition may end unexpectedly, and Firefox may lack the recognition API. The session passes the selected language to the browser. Capability detection checks API exposure, not permission or service health. Recognition depends on browser implementation and may use remote processing. Demo fallback remains available for unsupported browsers and uses no microphone. Live summaries show only observed cursor position and active duration; sample demo statistics remain separately labeled.

The comparison tokenizer is shared with script tokenization, including internal apostrophes, hyphens, decimal points, Unicode letters, Bengali text, and punctuation boundaries. Transcript display text retains the established word-only form and source offsets, while comparison normalization follows the script scanner.

Replaceable interim hypotheses retain an anchor from their first observation. A final revision is matched from that anchor, removes the obsolete interim hypothesis, and recomputes tentative progress from remaining active hypotheses. This prevents stale forward tentative cursors and avoids inheriting a distant correction's old cursor.

The existing benchmark on Node v22.23.4/Linux arm64 measured 100 matcher iterations over a 5,000-token script at 13.291 ms average, and 50,000 sequential lifecycle events at 0.206 ms average. Snapshot iterations over 50,000 retained segments averaged 0.408 ms in that run. The current full-history lifecycle and snapshot design intentionally retains event history, so no bounded-memory claim is made and no arbitrary eviction was introduced. Long-session retention remains a documented future optimization area. Rendering performance was not measured in a real browser.
