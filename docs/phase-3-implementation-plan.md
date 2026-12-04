# Phase 3 implementation plan

1. Inspect and preserve the Phase 2 lifecycle, matcher, and adaptive engine contracts.
2. Add a provider-independent speech contract, truthful browser capability detection, and cleanup-safe browser SpeechRecognition implementation.
3. Add a transcript adapter for stable IDs, revisions, duplicate suppression, and receive ordering.
4. Add a presentation session controller and React hook that feed the existing Phase 2 engine.
5. Replace timer-driven Studio progression with explicit Start/Pause/Resume/Stop controls and live alignment state while retaining a clearly labeled no-microphone demo fallback.
6. Add deterministic provider/adapter tests, document browser and privacy limitations, then run the full test suite, TypeScript check, build, diff check, and preview smoke test.

Phase 2 remains authoritative for matching, confidence, skips, ambiguity, and cursor semantics. No backend, audio storage, paid provider, credential, or Phase 4 work is included.
