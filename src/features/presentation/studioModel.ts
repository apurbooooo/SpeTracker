import type { AlignmentState, ScriptDocument } from '../alignment'

export type StudioMode = 'live' | 'demo'
export type ReadingPiece = { readonly key: string; readonly text: string; readonly tokenIndex: number | null; readonly state: 'spoken' | 'current' | 'upcoming' | 'skipped' | null }

/** Render from the exact source offsets used by alignment, including untouched gaps. */
export function readingPieces(document: ScriptDocument, mode: StudioMode, alignment: AlignmentState, demoCursor: number): readonly ReadingPiece[] {
  const pieces: ReadingPiece[] = []
  const committed = mode === 'demo' ? demoCursor : alignment.committedCursor
  const current = mode === 'demo' ? demoCursor : alignment.currentTokenIndex ?? 0
  const skipped = mode === 'demo' ? new Set<number>() : new Set(alignment.confirmedSkips)
  let offset = 0
  for (const token of document.tokens) {
    if (token.startOffset > offset) pieces.push({ key: `gap-${offset}`, text: document.originalText.slice(offset, token.startOffset), tokenIndex: null, state: null })
    const state = token.index < committed ? (skipped.has(token.index) ? 'skipped' : 'spoken') : token.index === current ? 'current' : 'upcoming'
    pieces.push({ key: token.id, text: document.originalText.slice(token.startOffset, token.endOffset), tokenIndex: token.index, state })
    offset = token.endOffset
  }
  if (offset < document.originalText.length) pieces.push({ key: `gap-${offset}`, text: document.originalText.slice(offset), tokenIndex: null, state: null })
  return pieces
}

export function readingProgress(tokenCount: number, cursor: number): number {
  return tokenCount ? Math.round(Math.min(tokenCount, Math.max(0, cursor)) / tokenCount * 100) : 0
}

export function demoCursorAt(elapsedSeconds: number, pace: number, tokenCount: number): number {
  return Math.min(tokenCount, Math.max(0, Math.floor(elapsedSeconds * pace)))
}
