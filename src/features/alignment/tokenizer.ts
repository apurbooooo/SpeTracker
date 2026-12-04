import { normalizeToken } from './normalizer'
import type { ScriptDocument, ScriptSpan, ScriptToken } from './types'

const wordChar = /[\p{L}\p{M}\p{N}]/u
const letter = /\p{L}/u
const digit = /\p{N}/u
const whitespace = /\s/u
const paragraphBreak = /\r?\n[ \t]*(?:\r?\n)+/gu
const abbreviations = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'u.s', 'u.k'])

function characterAt(text: string, offset: number): string {
  const point = text.codePointAt(offset)
  return point === undefined ? '' : String.fromCodePoint(point)
}

function isInternalConnector(text: string, offset: number, last: string, letterRun: number): boolean {
  const char = characterAt(text, offset)
  const next = characterAt(text, offset + char.length)
  if (!wordChar.test(next)) return false
  if (char === "'" || char === '’' || char === 'ʼ' || char === '-' || /[\u2010-\u2015]/u.test(char)) return true
  if (char === '.') return (digit.test(last) && digit.test(next)) || (letter.test(last) && letter.test(next) && letterRun === 1)
  return false
}

function scanTokens(text: string, start: number, end: number, revisionId: string, paragraphIndex: number): ScriptToken[] {
  const tokens: ScriptToken[] = []
  let offset = start
  while (offset < end) {
    const first = characterAt(text, offset)
    if (!wordChar.test(first)) { offset += first.length; continue }
    const tokenStart = offset
    let last = ''
    let letterRun = 0
    while (offset < end) {
      const char = characterAt(text, offset)
      if (wordChar.test(char)) {
        last = char
        letterRun = letter.test(char) ? letterRun + 1 : 0
        offset += char.length
      } else if (isInternalConnector(text, offset, last, letterRun) && offset + char.length < end) {
        offset += char.length
        letterRun = 0
      } else break
    }
    // Attached punctuation belongs to the displayed token; source gaps retain whitespace.
    while (offset < end) {
      const char = characterAt(text, offset)
      if (wordChar.test(char) || whitespace.test(char)) break
      offset += char.length
    }
    const index = tokens.length
    const display = text.slice(tokenStart, offset)
    tokens.push({ id: `${revisionId}:${index}`, index, text: display, normalized: normalizeToken(display),
      startOffset: tokenStart, endOffset: offset, sentenceIndex: -1, paragraphIndex })
  }
  return tokens
}

function endsSentence(token: ScriptToken): boolean {
  const withoutClosers = token.text.replace(/["'”’\)\]]+$/u, '')
  if (!/[.!?]$/u.test(withoutClosers)) return false
  if (/[!?]$/u.test(withoutClosers)) return true
  return !abbreviations.has(token.normalized)
}

/** Freeze text and derived spans for one presentation revision. */
export function prepareScript(scriptId: string, revisionId: string, originalText: string): ScriptDocument {
  if (!scriptId || !revisionId) throw new Error('Script and revision IDs are required')
  const tokens: ScriptToken[] = []
  const sentences: ScriptSpan[] = []
  const paragraphs: ScriptSpan[] = []
  let paragraphStart = 0
  const breaks = [...originalText.matchAll(paragraphBreak)]
  const ranges = breaks.map((match) => [match.index, match.index + match[0].length] as const)
  ranges.push([originalText.length, originalText.length])

  for (const [breakStart, breakEnd] of ranges) {
    const local = scanTokens(originalText, paragraphStart, breakStart, revisionId, paragraphs.length)
    if (local.length) {
      const firstTokenIndex = tokens.length
      for (const token of local) {
        const index = tokens.length
        tokens.push({ ...token, id: `${revisionId}:${index}`, index })
      }
      paragraphs.push({ index: paragraphs.length, startOffset: paragraphStart, endOffset: breakStart,
        firstTokenIndex, endTokenIndex: tokens.length })

      let sentenceStart = firstTokenIndex
      for (let index = firstTokenIndex; index < tokens.length; index++) {
        if (endsSentence(tokens[index]) || index === tokens.length - 1) {
          const sentenceIndex = sentences.length
          for (let member = sentenceStart; member <= index; member++) {
            tokens[member] = { ...tokens[member], sentenceIndex }
          }
          sentences.push({ index: sentenceIndex, startOffset: tokens[sentenceStart].startOffset,
            endOffset: tokens[index].endOffset, firstTokenIndex: sentenceStart, endTokenIndex: index + 1 })
          sentenceStart = index + 1
        }
      }
    }
    paragraphStart = breakEnd
  }

  return Object.freeze({ scriptId, revisionId, originalText,
    tokens: Object.freeze(tokens.map((token) => Object.freeze(token))),
    sentences: Object.freeze(sentences.map((span) => Object.freeze(span))),
    paragraphs: Object.freeze(paragraphs.map((span) => Object.freeze(span))) })
}
