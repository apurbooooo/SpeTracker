import { defaultSettings, sampleScripts } from '../data'
import type { Script, Settings } from '../types'

const SCRIPTS_KEY = 'spetracker:scripts'
const SETTINGS_KEY = 'spetracker:settings'

export function loadScripts(): Script[] {
  try {
    const saved = localStorage.getItem(SCRIPTS_KEY)
    return saved ? JSON.parse(saved) as Script[] : sampleScripts
  } catch {
    return sampleScripts
  }
}

export function saveScripts(scripts: Script[]) {
  localStorage.setItem(SCRIPTS_KEY, JSON.stringify(scripts))
}

export function loadSettings(): Settings {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY)
    return saved ? { ...defaultSettings, ...JSON.parse(saved) } : defaultSettings
  } catch {
    return defaultSettings
  }
}

export function saveSettings(settings: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}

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
