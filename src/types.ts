export type View = 'home' | 'dashboard' | 'editor' | 'studio' | 'summary' | 'settings' | 'about'
export type DemoScenario = 'rehearsal' | 'skipped'

export type Script = {
  id: string
  title: string
  text: string
  updatedAt: string
  duration: string
  status: 'Ready' | 'Draft' | 'Practice'
  accent: string
}

export type ScriptDraft = { id: string; title: string; text: string }
export type Workspace = { selectedId: string | null; drafts: Record<string, ScriptDraft> }

export type Settings = {
  fontSize: number
  pace: number
  theme: 'dark' | 'light'
  autoScroll: boolean
  reduceMotion: boolean
  highContrast: boolean
  showTranscript: boolean
  keepScreenAwake: boolean
  speechLanguage: string
}

export type WordState = 'spoken' | 'current' | 'upcoming' | 'skipped'
