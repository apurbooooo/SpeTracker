# SpeTracker Engineering Audit, Provider Feasibility & Language Roadmap

**Audit baseline:** Branch `main`, commit `2e54757` (`fix: harden Phase 3 alignment and recognition lifecycle`), clean working tree.

---

## 1. Verified Baseline Issues

1. **Repository documentation (`README.md`)**: Contained unresolved Git merge conflict markers (`<<<<<<< HEAD`, `=======`, `>>>>>>> origin/main`) and outdated Phase 1 descriptions claiming no microphone/speech integration existed.
2. **Phase 2 alignment skip ambiguity (`src/features/alignment/sequenceMatcher.ts`)**: `matchTranscript` flagged `ambiguous = true` whenever the top two window-start candidates had scores within `0.25` and equal `exactCount` — even when both candidates aligned the transcript to the **exact same script token indices** and `suggestedCursor` (e.g., skipping one or more words after `cursor`: `start = cursor` with a leading deletion vs `start = cursor + 1` with zero deletions differ by `|0.30 - 0.25| = 0.05 <= 0.25`). As a result, `AdaptiveAlignmentEngine` rejected valid finals as ambiguous and stalled whenever a presenter skipped a word or sentence between segments.
3. **Phase 2 backward paragraph resynchronization (`src/features/alignment/alignmentEngine.ts`)**:
   - `windowBack = 24` tokens is smaller than a typical paragraph (e.g., paragraph 3 in `sampleScriptText` is 44 tokens), preventing recovery when a presenter returns to an earlier paragraph >24 tokens back.
   - Backward resynchronization did not prune stale `confirmedSkips` at indices `>= committedCursor`.
   - `alignCandidate` computed `suggestedCursor` from all `evidence` (including `'substitute'` operations) rather than `'match'` evidence.
4. **Speech provider architecture & lifecycle (`src/features/speech/`, `src/features/presentation/usePresentationSession.ts`)**:
   - Recognition language was hardcoded to `'en-US'` in `BrowserSpeechProvider`; `SpeechProvider` had no `start(handlers, options)` contract or provider capability metadata; `TranscriptAdapter` hardcoded the `'browser-'` ID prefix and ignored `language`.
   - **Chromium interim `confidence: 0` bug**: Chromium's Web Speech API emits `confidence: 0` on interim results. Forwarding `0` into `AdaptiveAlignmentEngine` yielded `combinedConfidence = match.confidence * 0 = 0 < 0.3`, blocking all interim cursor updates until finalization.
   - **Pending-start cancellation / concurrency leak**: `BrowserSpeechProvider.start()` awaited `terminate()` without serializing concurrent starts or honoring an abort/stop/dispose invoked during the termination grace window, risking an orphaned recognizer starting the microphone after disposal.
   - **`finish()` timeout cleanup bug**: `PresentationSessionController.finish()` created an un-tracked `setTimeout` deadline that was not cleared by `reset()` or `dispose()`.
   - **Web Speech error classification**: `no-speech`, `network`, and `language-not-supported` all collapsed to `'service-error'` (`recoverable: true`).
5. **UI & performance**: `StudioPage` re-rendered all token `<span>` elements on 1-second timer ticks even when `pieces` and `displayIndex` were unchanged.

---

## 2. Sherpa-ONNX WebAssembly Feasibility Evaluation

Target project: [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx)

### Technical Assessment

| Dimension | Assessment |
|---|---|
| **Browser compatibility** | Single-threaded WASM SIMD works across modern Chromium and Firefox (including Firefox on Linux, where Web Speech API is absent). Multi-threaded WASM (`pthread` / `SharedArrayBuffer`) requires Cross-Origin Isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`), which static hosts without custom HTTP headers do not provide by default. |
| **WASM feasibility** | Official `sherpa-onnx` npm package targets Node.js native C++ addons, not browsers. Browser deployment requires building C++ + ONNX Runtime via Emscripten (`build-wasm-simd-asr.sh`) or adopting community wrappers (e.g., `@anov/sherpa-web`), producing ~10–20 MB of `.wasm` + JS glue. |
| **Streaming recognition** | Supported via `OnlineRecognizer` with streaming **Zipformer** (Transducer/CTC) or **Paraformer** models, plus optional Silero VAD (~1.5–2 MB) and endpointing to emit incremental partial results and finalized utterances. |
| **Model size & download** | Quantized (`int8`) English streaming Zipformer models require roughly **30–60 MB** (`encoder.int8.onnx`, `decoder.onnx`, `joiner.int8.onnx`, `tokens.txt`), plus ~10–20 MB WASM runtime and optional ~2 MB Silero VAD (**~50–100 MB total client download**). |
| **CPU & memory usage** | Single-threaded WASM runs entirely on CPU; inference must run in a dedicated **Web Worker** fed by an **AudioWorklet** resampling microphone input to 16 kHz mono Float32 PCM to avoid blocking React UI rendering. Expect ~150–400 MB WASM heap depending on model and thread configuration. |
| **Interim transcript latency** | Streaming chunk sizes (typically 160–320 ms frames) allow low-latency partial transcripts once the model is loaded and warmed up, without network round-trips. |
| **English recognition quality** | Streaming Zipformer English models provide usable real-time English ASR for clear speech, though accuracy trails large cloud/offline Whisper models on noisy audio, heavy accents, or domain-specific vocabulary. |
| **Integration complexity** | High for a frontend-only static app: requires Emscripten WASM artifacts, external CDN/model hosting, IndexedDB/OPFS caching + download progress UI, checksum verification, `AudioWorklet` 16 kHz resampler, Web Worker messaging, and optionally COOP/COEP headers. |

### Blocker & Decision

Direct bundling of Sherpa-ONNX into SpeTracker's static repository is **not practical right now** because:
1. There is no zero-config official browser WASM npm package for Vite without managing prebuilt `.wasm`/`.data` binaries (~10–20 MB) and Emscripten glue.
2. Shipping ~30–80 MB of ONNX model weights inside the frontend bundle or Git repo degrades initial load and exceeds static bundle budgets; it requires an external model-asset CDN + OPFS/IndexedDB cache + download progress lifecycle.
3. Multi-threaded WASM requires `COOP`/`COEP` server headers that cannot be guaranteed across generic static hosting without host configuration.

### Concrete Integration Proposal

When offline/Firefox recognition becomes the primary milestone, implement `SherpaOnnxSpeechProvider` behind the existing `SpeechProvider` contract with zero changes to Phase 2 alignment or Studio logic:

1. **Provider lifecycle & loading**: Extend `SpeechProviderStatus` / UI preflight (already prepared via `SpeechSupport` metadata) to show model download/initialization progress (`'starting'`) and cache models in OPFS/IndexedDB.
2. **Audio capture pipeline**: Capture microphone via `navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })`, downsample in an `AudioWorkletNode` to **16 kHz mono Float32 PCM**, and post chunks to a dedicated **Web Worker**.
3. **WASM streaming worker**: Run `OnlineRecognizer` (single-threaded WASM SIMD fallback when `!window.crossOriginIsolated`, pthread SIMD when `crossOriginIsolated`) in the Web Worker, emitting `ProviderSpeechEvent` (`kind: 'interim'` while decoding a segment, `kind: 'final'` on `isEndpoint(stream)` or `stop()`, incrementing `resultIndex` per utterance).
4. **Verification**: Benchmark p50/p95 audio-chunk-to-transcript latency, WER on recorded English presentation audio, and worker heap retention across 30-minute sessions before shipping.

---

## 3. Future Language Support Requirements

English (`en-US`, `en-GB`, etc.) is the immediate validated target. Accepting Unicode or Bengali (`bn`) codepoints in `tokenizer.ts` **does not** constitute Bengali speech recognition. Adding Bengali and mixed Bengali-English support later requires:

1. **English speech recognition**: Stable streaming ASR with punctuation/contraction preservation and low-latency interim updates.
2. **Bengali speech recognition (`bn-BD`, `bn-IN`)**:
   - A provider and acoustic/language model trained specifically on Bengali speech (standard Web Speech availability for `bn-BD` varies heavily by browser/OS and is absent in Firefox; Sherpa-ONNX would require a dedicated Bengali Zipformer/CTC or Whisper-streaming model).
   - Normalization verification for Bengali Unicode normalization (`NFC`/`NFKC`), hasanta/virama conjuncts, nukta variants, candrabindu, and danda (`।`) handling—all without altering source display offsets.
3. **Mixed Bengali-English (code-switching) speech**:
   - Bilingual or code-switching ASR model capable of outputting both Bengali script and Latin-script English loanwords/technical terms within the same utterance (monolingual models often transliterate English words into Bengali script, e.g., `"প্রেজেন্টেশন"` vs `"presentation"`).
   - If the script is written in English and spoken with Bengali-transliterated ASR output (or vice versa), alignment would require a phonetic/transliteration equivalence layer or bilingual lexicon—Phase 2 currently uses exact normalized string matching only.
4. **Language selection**:
   - Explicit presenter language selector persisted in `Settings` (implemented for `SpeechProvider` configuration) with truthful capability feedback when a provider does not support the chosen language (`language-not-supported`).
5. **Language-specific model loading**:
   - For future local WASM/native providers, language selection must map to explicit model manifests (model URL, size, SHA-256, memory footprint), cancel in-flight model downloads cleanly on language switch, and release previous WASM recognizer memory before loading a new model.
