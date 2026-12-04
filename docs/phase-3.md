# SpeTracker Phase 3 — real-time speech tracking

Phase 3 connects the Phase 2 adaptive alignment engine to an explicit, browser-provided speech-recognition session. The alignment engine remains the single source of truth for script position; the UI never maintains a competing cursor.

## Architecture and data flow

`BrowserSpeechProvider` feature-detects `SpeechRecognition` / `webkitSpeechRecognition`, requests microphone access only from the Start listening button, and converts browser callbacks to provider events. `TranscriptAdapter` converts those events to the Phase 2 `TranscriptEvent` contract, retaining a stable segment ID per browser result index, monotonically increasing revisions, and a zero-based receive sequence. `PresentationSessionController` owns one prepared script, one Phase 2 `AdaptiveAlignmentEngine`, one adapter, and one provider. `usePresentationSession` exposes its immutable snapshot to the Studio UI.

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

A provider implements `SpeechProvider`: `support`, `start(handlers)`, `stop()`, and `abort()`. It emits interim/final text with a provider result index and optional recognition confidence. Providers do not match script text. A future cloud, native, or on-device provider can implement this contract without changing Phase 2 or the Studio.

## Transcript adapter behavior

The adapter trims and ignores empty hypotheses, assigns `browser-result-N` segment IDs, increments revisions when a result changes or transitions interim-to-final, suppresses unchanged duplicate hypotheses, and assigns monotonically increasing receive sequences. Recognition confidence remains separate from alignment confidence. The adapter does not perform script matching.

## Session lifecycle

A presentation starts only after an explicit click. Start resets the Phase 2 engine and session clock, then starts the provider. Interim events update tentative progress; final events commit only under the existing Phase 2 confidence and ambiguity rules. Pause stops recognition while preserving committed progress. Resume starts recognition again without resetting the engine. Stop/End aborts recognition, clears timers, and removes provider listeners. Component unmount disposes the session.

## Permission, privacy, and errors

SpeTracker never requests microphone permission on application load or when opening the Studio. It does not record, store, or upload raw audio. Browser recognition may use browser/vendor recognition services; this implementation does not claim that recognition is offline. Permission denial, missing microphone, service errors, unexpected termination, and unsupported browsers are surfaced in the Studio rather than silently treated as successful listening.

## Browser compatibility

The implementation performs runtime feature detection and does not fake recognition when the API is absent. The current target browser is Firefox on Linux; Firefox commonly does not expose the Web Speech recognition API, so Firefox receives a truthful unsupported-browser state. Chromium-family browsers may expose the prefixed or unprefixed API, but actual availability depends on browser version, platform, permissions, and service configuration. Automated tests use the fake provider and never require a physical microphone.

## Testing

Run:

```sh
npm test
node --test tests/phase3.test.mjs
npx tsc -b --pretty false
npm run build
git diff --check
```

The Phase 3 tests cover adapter revisions, stable IDs, duplicate prevention, empty results, support detection, and fake-provider start/stop behavior. Phase 1 and Phase 2 suites remain unchanged and run through `npm test`.

## Known limitations and future provider integration points

The browser provider exposes the browser's recognition behavior, which can stop unexpectedly and may not be available in Firefox. Language is currently `en-US`; the provider contract can later accept a session language. The current browser adapter uses result indices as segment identity because that is the stable identity available at this boundary; a future provider should provide an equivalent stable segment ID. Demo fallback remains available for unsupported browsers, but it is clearly labeled and never presents simulated movement as live recognition.
