import type { DemoScenario, WordState } from '../types'
import { skippedWordIndexes } from '../data'

export function tokenize(text: string) {
  return text.trim().split(/\s+/).filter(Boolean)
}

export function wordState(index: number, currentIndex: number, scenario: DemoScenario): WordState {
  if (scenario === 'skipped' && skippedWordIndexes.has(index) && index < currentIndex) return 'skipped'
  if (index < currentIndex) return 'spoken'
  if (index === currentIndex) return 'current'
  return 'upcoming'
}

export function nextSentenceIndex(text: string, currentIndex: number, direction: 1 | -1) {
  const words = tokenize(text)
  const boundaries = words.reduce<number[]>((acc, word, index) => {
    if (/[.!?]$/.test(word)) acc.push(index + 1)
    return acc
  }, [])
  const nextBoundary = boundaries.find((boundary) => direction === 1 ? boundary > currentIndex : boundary < currentIndex)
  if (direction === 1) return Math.min(nextBoundary ?? words.length, Math.max(0, words.length - 1))
  const previousBoundaries = boundaries.filter((boundary) => boundary < currentIndex)
  const previous = previousBoundaries[previousBoundaries.length - 2] ?? 0
  return previous
}

export function formatTimer(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
