<<<<<<< HEAD
# SpeTracker

SpeTracker is a polished frontend-only teleprompter prototype for presenters who want to keep their place without losing their voice. The interface moves between a warm editorial marketing page and a deep charcoal presentation workspace with mint spoken states, a lime current-word cue, and a clearly labeled local demo mode.

## What is included

The project includes a landing page, dashboard, script editor, presentation studio, sample session summary, settings, and about view. The experience is navigable without a backend: scripts and preferences are saved in `localStorage`, sample content can be loaded into the editor, and the presentation studio can simulate both a natural rehearsal and a skipped-words study.

The microphone, transcript, waveform, timers, and word-state transitions in the presentation studio are prepared UI concepts driven by local mock data. The prototype never requests microphone permission, does not perform speech recognition, and does not send script or voice data to an AI service.

## Local development

```bash
npm install
npm run dev
```

Vite starts the development server at `http://localhost:3000`.

## Production build

```bash
npm run build
npm run preview
```

The production files are emitted to `dist/` and can be served as a static site. The app uses relative client-side routes (`/`, `/dashboard`, `/editor`, `/studio`, `/summary`, `/settings`, `/about`); configure the host to fall back to `index.html` for those paths.

## Project structure

- `src/App.tsx` — application shell, view navigation, reusable UI primitives, and the product views.
- `src/data.ts` — sample scripts, transcript lines, default settings, and skipped-word mock data.
- `src/lib/storage.ts` — localStorage persistence and script statistics.
- `src/lib/demoEngine.ts` — deterministic word-state and sentence navigation helpers.
- `src/styles.css` — design tokens, responsive layouts, interaction states, and reduced-motion rules.
- `public/manus-routes.json` — route manifest for the managed preview.

## Design notes

The visual language is an “Editorial Instrument”: Swiss editorial typography meets a quiet broadcast control room. The marketing experience uses warm paper and ink; the application uses near-black charcoal, soft white, mint, and the ownable Signal Lime `#D6F45B`. Motion is restrained and stateful, and `prefers-reduced-motion` is honored.

## Future integration seam

A future speech provider can replace the deterministic functions in `src/lib/demoEngine.ts` with an alignment stream while keeping the current `WordState` vocabulary (`spoken`, `current`, `upcoming`, `skipped`) and the Presentation Studio UI contract intact.
=======
# SpTracker
>>>>>>> origin/main
