/** All offsets are UTF-16 code-unit offsets into originalText: [startOffset, endOffset). */
export interface ScriptToken {
  readonly id: string
  readonly index: number
  readonly text: string
  readonly normalized: string
  readonly startOffset: number
  readonly endOffset: number
  readonly sentenceIndex: number
  readonly paragraphIndex: number
}

export interface ScriptSpan {
  readonly index: number
  readonly startOffset: number
  readonly endOffset: number
  readonly firstTokenIndex: number
  readonly endTokenIndex: number
}

export interface ScriptDocument {
  readonly scriptId: string
  readonly revisionId: string
  readonly originalText: string
  readonly tokens: readonly ScriptToken[]
  readonly sentences: readonly ScriptSpan[]
  readonly paragraphs: readonly ScriptSpan[]
}
