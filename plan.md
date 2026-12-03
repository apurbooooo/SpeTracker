# SpeTracker implementation plan

## Product scope
SpeTracker is a frontend-only, multi-view teleprompter prototype. It will use local mock data and localStorage only. There is no authentication, backend, database, microphone permission, speech recognition, AI service, or server-side business logic. The demo engine is deterministic and explicitly labeled DEMO MODE.

## Design directions considered
- Editorial Instrument — 0.06 probability: warm paper, ink-black typography, and a single acid-lime signal color arranged like a print spread translated into software.
- Quiet Athleticism — 0.03 probability: dark studio surfaces, measured grid lines, and motion that behaves like breath and tempo.
- Archive / Broadcast Desk — 0.07 probability: high-contrast reading surfaces, editorial annotations, and a broadcast-inspired control language.

### Chosen direction: Editorial Instrument

**Design Movement:** Swiss editorial typography meets quiet broadcast control rooms: a restrained, high-contrast composition where reading rhythm is the visual system.

**Core Principles:** Make the script the hero; use contrast instead of decoration; let motion communicate state; design every control as a calm instrument.

**Color Philosophy:** Marketing pages feel like warm off-white stock with ink-black type and one ownable signal color, chartreuse-lime. The app moves into near-black charcoal so mint spoken states and lime current states have room to read clearly. Amber is reserved for attention, never decoration.

**Layout Paradigm:** Split editorial compositions and asymmetrical rails instead of centered marketing cards. The landing page uses a left narrative column and an offset live reading instrument; app pages use a persistent left rail, generous reading columns, and compact command strips.

**Signature Elements:** The SpeTracker mark is a small outlined speech capsule with a vertical reading cursor; a thin lime progress rule appears at the edge of reading surfaces; interface labels use compact uppercase mono styling for state and metadata.

**Interaction Philosophy:** Every interaction should feel like adjusting a physical reading desk: press states are brief and tactile, navigation is quick, and transitions preserve spatial context. Demo actions update visible state and status copy so no interaction feels simulated without explanation.

**Animation:** Use opacity/translate entrances, springy but restrained control feedback, smooth word-state transitions, a low-amplitude waveform, and a paced demo auto-scroll. Respect `prefers-reduced-motion` by reducing movement to instant or crossfade changes.

**Typography System:** Use Manrope for product/UI text and a readable serif-style system fallback for presentation script moments via a dedicated `.reading-copy` stack. Headings are tight and confident; labels are small, tracked, uppercase, and secondary. Presentation copy uses generous line-height and adjustable size.

**Brand Essence:** A calm, intelligent teleprompter for people who want to sound like themselves under pressure. Personality: composed, attentive, assured.

**Brand Voice:** Direct, humane, quietly confident. Example lines: “Keep your place. Keep your voice.” and “Practice the moment, not the panic.”

**Wordmark & Logo:** A compact rounded speech capsule holding a vertical cursor, paired with the SpeTracker wordmark in a custom-weight sans style.

**Signature Brand Color:** Signal Lime `#D6F45B` — a vivid, ownable cue for the exact moment the product is listening and the next word is yours.

## Implementation approach
- Vite + React + TypeScript with Tailwind CSS and Framer Motion.
- A single client-side shell (`App.tsx`) handles view state and lightweight route synchronization via `history.pushState`, with reusable components for navigation, logo, buttons, cards, script text, waveform, and settings controls.
- `src/data.ts` contains realistic sample presentations and demo scenarios, including repeated and skipped words.
- `src/lib/storage.ts` owns localStorage reads/writes for scripts, settings, and the last selected view.
- `src/lib/demoEngine.ts` owns deterministic word-state progression and timer-friendly actions; it never accesses the microphone.
- `src/styles.css` owns tokens, responsive layout, typography, scrollbar treatment, focus states, and reduced-motion behavior.
- `public/manus-routes.json` lists the seven supported views for the Webdev route manifest.

## View structure
- `/` — marketing landing page with interactive hero instrument and scroll-to-section anchors.
- `/dashboard` — scripts overview, search, recent sample, quick-start panel.
- `/editor` — distraction-free writing surface with sample load, stats, pace/font controls, save, and start.
- `/studio` — presentation studio with demo mode, controls, waveform, transcript, progress and fullscreen.
- `/summary` — sample session review with timeline, coverage, and suggestions.
- `/settings` — appearance, typography, auto-scroll, motion and accessibility preferences.
- `/about` — lightweight product/about view used by the footer and navigation.

## Dependencies and serving
Dependencies are limited to React, React DOM, Framer Motion, Lucide React, TypeScript, Vite, Tailwind CSS, PostCSS, and Autoprefixer. The development command is `npm run dev -- --host 0.0.0.0`; production uses `npm run build` and serves the generated `dist` directory as static output.
