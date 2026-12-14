import type { ProviderSpeechEvent } from './types'
import type { TranscriptEvent } from '../alignment'

export class TranscriptAdapter {
  private readonly revisions = new Map<string, number>()
  private readonly lastByResult = new Map<string, string>()
  private receiveSequence = 0

  constructor(
    private readonly sessionId: string,
    private readonly provider = 'browser-speech',
    private defaultLanguage?: string,
  ) {}

  setLanguage(language: string | undefined): void {
    this.defaultLanguage = language
  }

  reset(): void { this.revisions.clear(); this.lastByResult.clear(); this.receiveSequence = 0 }

  adapt(input: ProviderSpeechEvent): TranscriptEvent | null {
    const text = input.text.trim()
    const provider = input.provider ?? this.provider
    const segmentPrefix = provider === 'browser-speech' ? 'browser' : provider
    const segmentId = `${segmentPrefix}-${input.runId}-result-${input.resultIndex}`
    if (!text && input.kind !== 'retract') return null
    const previous = this.lastByResult.get(segmentId)
    if (input.kind === 'retract' && (!previous || previous.startsWith('final:'))) return null
    const revision = this.revisions.get(segmentId) ?? 0
    if (previous === `${input.kind}:${text}`) return null
    const nextRevision = previous === undefined ? revision : revision + 1
    this.revisions.set(segmentId, nextRevision)
    this.lastByResult.set(segmentId, `${input.kind}:${text}`)
    const language = input.language ?? this.defaultLanguage
    return {
      sessionId: this.sessionId,
      segmentId,
      revision: nextRevision,
      kind: input.kind,
      text,
      provider,
      ...(language === undefined ? {} : { language }),
      ...(input.confidence === undefined ? {} : { recognitionConfidence: Math.max(0, Math.min(1, input.confidence)) }),
      ...(input.providerTimestampMs === undefined ? {} : { providerTimestampMs: input.providerTimestampMs }),
      receiveSequence: this.receiveSequence++,
    }
  }
}
