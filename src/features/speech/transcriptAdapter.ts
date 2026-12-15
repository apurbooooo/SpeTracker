import type { ProviderSpeechEvent } from './types'
import type { TranscriptEvent } from '../alignment'

export class TranscriptAdapter {
  private readonly revisions = new Map<string, number>()
  private readonly lastByResult = new Map<string, string>()
  private readonly openInterims = new Map<string, ProviderSpeechEvent>()
  private receiveSequence = 0

  constructor(
    private readonly sessionId: string,
    private readonly provider = 'browser-speech',
    private defaultLanguage?: string,
  ) {}

  setLanguage(language: string | undefined): void {
    this.defaultLanguage = language
  }

  reset(): void { this.revisions.clear(); this.lastByResult.clear(); this.openInterims.clear(); this.receiveSequence = 0 }

  retractInterims(): TranscriptEvent[] {
    const retractions: TranscriptEvent[] = []
    for (const interim of this.openInterims.values()) {
      const event = this.adapt({ ...interim, text: '', kind: 'retract', confidence: undefined })
      if (event) retractions.push(event)
    }
    return retractions
  }

  adapt(input: ProviderSpeechEvent): TranscriptEvent | null {
    if (!Number.isSafeInteger(input.resultIndex) || input.resultIndex < 0) return null
    const text = input.text.trim()
    const provider = input.provider ?? this.provider
    const segmentPrefix = provider === 'browser-speech' ? 'browser' : provider
    const segmentId = `${segmentPrefix}-${input.runId}-result-${input.resultIndex}`
    if (!text && input.kind !== 'retract') return null
    const previous = this.lastByResult.get(segmentId)
    if (previous?.startsWith('final:') || (input.kind === 'retract' && !this.openInterims.has(segmentId))) return null
    const revision = this.revisions.get(segmentId) ?? 0
    if (previous === `${input.kind}:${text}`) return null
    const nextRevision = previous === undefined ? revision : revision + 1
    this.revisions.set(segmentId, nextRevision)
    this.lastByResult.set(segmentId, `${input.kind}:${text}`)
    if (input.kind === 'interim') this.openInterims.set(segmentId, input)
    else this.openInterims.delete(segmentId)
    const language = input.language ?? this.defaultLanguage
    const confidence = typeof input.confidence === 'number' && Number.isFinite(input.confidence)
      ? Math.max(0, Math.min(1, input.confidence)) : undefined
    const timestamp = input.providerTimestampMs
    return {
      sessionId: this.sessionId,
      segmentId,
      revision: nextRevision,
      kind: input.kind,
      text,
      provider,
      ...(language === undefined ? {} : { language }),
      ...(confidence === undefined ? {} : { recognitionConfidence: confidence }),
      ...(typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp >= 0 ? { providerTimestampMs: timestamp } : {}),
      receiveSequence: this.receiveSequence++,
    }
  }
}
