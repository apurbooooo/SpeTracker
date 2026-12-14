export type { SpeechProcessingLocality, SpeechProvider, SpeechProviderError, SpeechProviderErrorCode, SpeechProviderHandlers, SpeechProviderOptions, SpeechProviderStatus, SpeechSupport, ProviderSpeechEvent } from './types'
export { BrowserSpeechProvider, detectSpeechSupport } from './browserSpeechProvider'
export { TranscriptAdapter } from './transcriptAdapter'

import type { ProviderSpeechEvent, SpeechProvider, SpeechProviderHandlers, SpeechProviderOptions, SpeechSupport } from './types'

export class FakeSpeechProvider implements SpeechProvider {
  readonly id = 'fake-speech'
  readonly support: SpeechSupport = { supported: true, constructorName: 'fake', reason: null, providerId: 'fake-speech', processingLocality: 'local' }
  private handlers: SpeechProviderHandlers | null = null
  private active = false
  lastOptions: SpeechProviderOptions | undefined
  constructor(private readonly events: readonly ProviderSpeechEvent[] = []) {}
  async start(handlers: SpeechProviderHandlers, options?: SpeechProviderOptions): Promise<void> {
    this.handlers = handlers
    this.lastOptions = options
    this.active = true
    handlers.onStatus?.('listening')
    for (const event of this.events) if (this.active) handlers.onResult(event)
  }
  stop(): void { this.active = false; this.handlers?.onStatus?.('stopped'); this.handlers?.onEnd?.(); this.handlers = null }
  abort(): void { this.stop() }
  emit(event: ProviderSpeechEvent): void { if (this.active) this.handlers?.onResult(event) }
}
