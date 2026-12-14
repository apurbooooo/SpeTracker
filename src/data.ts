import type { Script, Settings } from './types'

export const sampleScriptText = `Good morning everyone, and thank you for being here.

Today I want to talk about the small decisions that shape a big idea. Not the dramatic, headline-making moments — the quiet choices made before anyone is watching.

A good presentation is one of those choices. It is a promise to make an idea easier to carry from one mind to another. When we slow down, leave room for a breath, and choose the next sentence with care, people can meet us there.

So this is not a talk about being perfect. It is a talk about being present. Thank you.`

export const sampleScripts: Script[] = [
  {
    id: 'opening-keynote',
    title: 'Opening keynote — The quiet decisions',
    text: sampleScriptText,
    updatedAt: 'Edited today, 09:42',
    duration: '03:12',
    status: 'Practice',
    accent: 'lime',
  },
  {
    id: 'design-crit',
    title: 'Design critique — A kinder interface',
    text: 'Interfaces teach people what to expect. Our job is to make that lesson generous. Today I will walk through three choices that make a product feel calmer, clearer, and more human.',
    updatedAt: 'Edited yesterday, 16:18',
    duration: '01:48',
    status: 'Ready',
    accent: 'mint',
  },
  {
    id: 'research-pitch',
    title: 'Research pitch — The first five minutes',
    text: 'The first five minutes are not a preamble. They are the moment a room decides whether to lean in. This pitch is about building that invitation with evidence, empathy, and a clear next step.',
    updatedAt: 'Edited Nov 28, 11:06',
    duration: '02:26',
    status: 'Draft',
    accent: 'amber',
  },
]

export const defaultSettings: Settings = {
  fontSize: 32,
  pace: 1,
  theme: 'dark',
  autoScroll: true,
  reduceMotion: false,
  highContrast: false,
  showTranscript: true,
  keepScreenAwake: false,
  speechLanguage: 'en-US',
}

export const speechLanguageOptions: readonly { readonly code: string; readonly label: string }[] = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'en-AU', label: 'English (Australia)' },
  { code: 'en-IN', label: 'English (India)' },
]

export const demoTranscript = [
  'Good morning everyone, and thank you for being here.',
  'Today I want to talk about the small decisions that shape a big idea.',
  'Not the dramatic, headline-making moments — the quiet choices made before anyone is watching.',
  'A good presentation is one of those choices.',
  'It is a promise to make an idea easier to carry from one mind to another.',
  'When we slow down, leave room for a breath, and choose the next sentence with care, people can meet us there.',
  'So this is not a talk about being perfect. It is a talk about being present.',
  'Thank you.',
]

export const skippedTranscript = [
  'Good morning everyone, and thank you for being here.',
  'Today I want to talk about the small decisions that shape a big idea.',
  'A good presentation is one of those choices.',
  'It is a promise to make an idea easier to carry from one mind to another.',
  'So this is not a talk about being perfect. It is a talk about being present.',
  'Thank you.',
]

export const skippedWordIndexes = new Set([18, 19, 20, 21, 22, 23, 24, 25])
