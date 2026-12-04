export type { SpeechProvider, SpeechProviderError, SpeechProviderHandlers, SpeechProviderStatus, SpeechSupport, ProviderSpeechEvent } from './types'
export { BrowserSpeechProvider, detectSpeechSupport } from './browserSpeechProvider'
export { TranscriptAdapter } from './transcriptAdapter'

import type { ProviderSpeechEvent, SpeechProvider, SpeechProviderHandlers, SpeechSupport } from './types'

export class FakeSpeechProvider implements SpeechProvider {
  readonly support: SpeechSupport = { supported: true, constructorName: 'fake', reason: null }
  private handlers: SpeechProviderHandlers | null = null
  private active = false
  constructor(private readonly events: readonly ProviderSpeechEvent[] = []) {}
  async start(handlers: SpeechProviderHandlers): Promise<void> { this.handlers = handlers; this.active = true; handlers.onStatus?.('listening') }
  stop(): void { this.active = false; this.handlers?.onStatus?.('stopped'); this.handlers?.onEnd?.(); this.handlers = null }
  abort(): void { this.stop() }
  emit(event: ProviderSpeechEvent): void { if (this.active) this.handlers?.onResult(event) }
}
