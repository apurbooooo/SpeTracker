import type { ProviderSpeechEvent } from './types'
import type { TranscriptEvent } from '../alignment'

export class TranscriptAdapter {
  private readonly revisions = new Map<number, number>()
  private readonly lastByResult = new Map<number, string>()
  private receiveSequence = 0

  constructor(private readonly sessionId: string, private readonly provider = 'browser-speech') {}

  reset(): void { this.revisions.clear(); this.lastByResult.clear(); this.receiveSequence = 0 }

  adapt(input: ProviderSpeechEvent): TranscriptEvent | null {
    const text = input.text.trim()
    if (!text) return null
    const previous = this.lastByResult.get(input.resultIndex)
    const revision = this.revisions.get(input.resultIndex) ?? 0
    if (previous === `${input.kind}:${text}`) return null
    const nextRevision = previous === undefined ? revision : revision + 1
    this.revisions.set(input.resultIndex, nextRevision)
    this.lastByResult.set(input.resultIndex, `${input.kind}:${text}`)
    return {
      sessionId: this.sessionId,
      segmentId: `browser-result-${input.resultIndex}`,
      revision: nextRevision,
      kind: input.kind,
      text,
      provider: this.provider,
      ...(input.confidence === undefined ? {} : { recognitionConfidence: Math.max(0, Math.min(1, input.confidence)) }),
      ...(input.providerTimestampMs === undefined ? {} : { providerTimestampMs: input.providerTimestampMs }),
      receiveSequence: this.receiveSequence++,
    }
  }
}
