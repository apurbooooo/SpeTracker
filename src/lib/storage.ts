import { defaultSettings, sampleScripts } from '../data'
import type { Script, Settings, Workspace } from '../types'

const SCRIPTS_KEY = 'spetracker:scripts'
const SETTINGS_KEY = 'spetracker:settings'
const WORKSPACE_KEY = 'spetracker:workspace:v1'
const emptyWorkspace = (): Workspace => ({ selectedId: null, drafts: {} })
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isScript = (value: unknown): value is Script => isRecord(value) &&
  typeof value.id === 'string' && value.id.length > 0 && typeof value.title === 'string' &&
  typeof value.text === 'string' && typeof value.updatedAt === 'string' &&
  typeof value.duration === 'string' && ['Ready', 'Draft', 'Practice'].includes(String(value.status)) &&
  typeof value.accent === 'string'
const isDraft = (value: unknown): value is Workspace['drafts'][string] => isRecord(value) &&
  typeof value.id === 'string' && value.id.length > 0 && typeof value.title === 'string' && typeof value.text === 'string'

function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function loadScripts(): Script[] {
  try {
    const saved = localStorage.getItem(SCRIPTS_KEY)
    if (!saved) return sampleScripts
    const parsed: unknown = JSON.parse(saved)
    if (!Array.isArray(parsed) || !parsed.every(isScript)) return sampleScripts
    const ids = parsed.map((script) => script.id)
    return new Set(ids).size === ids.length ? parsed : sampleScripts
  } catch {
    return sampleScripts
  }
}

export function saveScripts(scripts: Script[]): boolean { return write(SCRIPTS_KEY, scripts) }

export function loadWorkspace(): Workspace {
  try {
    const saved = localStorage.getItem(WORKSPACE_KEY)
    if (!saved) return emptyWorkspace()
    const parsed: unknown = JSON.parse(saved)
    if (!isRecord(parsed) || !isRecord(parsed.drafts) ||
      !(parsed.selectedId === null || typeof parsed.selectedId === 'string')) return emptyWorkspace()
    const drafts = Object.values(parsed.drafts)
    if (!drafts.every(isDraft) || drafts.some((draft) => parsed.drafts && (parsed.drafts as Record<string, unknown>)[draft.id] !== draft)) return emptyWorkspace()
    return parsed as Workspace
  } catch {
    return emptyWorkspace()
  }
}

export function saveWorkspace(workspace: Workspace): boolean { return write(WORKSPACE_KEY, workspace) }

export function loadSettings(): Settings {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY)
    if (!saved) return defaultSettings
    const parsed: unknown = JSON.parse(saved)
    if (!isRecord(parsed)) return defaultSettings
    const migratedLanguage =
      !('speechLanguage' in parsed) || parsed.speechLanguage === undefined
        ? defaultSettings.speechLanguage
        : parsed.speechLanguage
    const settings = { ...defaultSettings, ...parsed, speechLanguage: migratedLanguage }
    if (!Number.isFinite(settings.fontSize) || settings.fontSize < 24 || settings.fontSize > 48 ||
      !Number.isFinite(settings.pace) || settings.pace < 0.7 || settings.pace > 1.5 ||
      !['dark', 'light'].includes(settings.theme) ||
      typeof settings.speechLanguage !== 'string' || !settings.speechLanguage.trim() ||
      !['autoScroll', 'reduceMotion', 'highContrast', 'showTranscript', 'keepScreenAwake'].every((key) => typeof settings[key as keyof Settings] === 'boolean')) return defaultSettings
    return { ...settings, speechLanguage: settings.speechLanguage.trim() } as Settings
  } catch {
    return defaultSettings
  }
}

export function saveSettings(settings: Settings): boolean { return write(SETTINGS_KEY, settings) }

export function formatWordCount(text: string) {
  return text.trim() ? text.trim().split(/\s+/).length : 0
}

export function formatDuration(text: string, pace = 1) {
  const words = formatWordCount(text)
  const seconds = Math.max(0, Math.round((words / (135 * pace)) * 60))
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
}
