export type SpeechRecognitionKind = 'interim' | 'final' | 'retract'

export type SpeechSupport = {
  readonly supported: boolean
  readonly constructorName: string | null
  readonly reason: string | null
}

export type ProviderSpeechEvent = {
  readonly resultIndex: number
  readonly runId: string
  readonly text: string
  readonly kind: SpeechRecognitionKind
  readonly confidence?: number
  readonly providerTimestampMs?: number
}

export type SpeechProviderStatus = 'idle' | 'starting' | 'listening' | 'stopping' | 'stopped' | 'error'
export type SpeechProviderErrorCode = 'unsupported' | 'permission-denied' | 'microphone-unavailable' | 'service-error' | 'aborted' | 'unknown'

export type SpeechProviderError = {
  readonly code: SpeechProviderErrorCode
  readonly message: string
  readonly recoverable: boolean
}

export type SpeechProviderHandlers = {
  readonly onResult: (event: ProviderSpeechEvent) => void
  readonly onStatus?: (status: SpeechProviderStatus) => void
  readonly onError?: (error: SpeechProviderError) => void
  readonly onEnd?: () => void
}

export interface SpeechProvider {
  readonly support: SpeechSupport
  start(handlers: SpeechProviderHandlers): Promise<void>
  stop(): void
  abort(): void
}
