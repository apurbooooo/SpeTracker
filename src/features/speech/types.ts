export type SpeechRecognitionKind = 'interim' | 'final' | 'retract'
export type SpeechProcessingLocality = 'unknown' | 'conditional' | 'local' | 'remote'

export type SpeechSupport = {
  readonly supported: boolean
  readonly constructorName: string | null
  readonly reason: string | null
  readonly providerId?: string
  readonly processingLocality?: SpeechProcessingLocality
}

export type SpeechProviderOptions = {
  readonly language?: string
  readonly continuous?: boolean
  readonly interimResults?: boolean
}

export type ProviderSpeechEvent = {
  readonly resultIndex: number
  readonly runId: string
  readonly text: string
  readonly kind: SpeechRecognitionKind
  readonly confidence?: number
  readonly language?: string
  readonly provider?: string
  readonly providerTimestampMs?: number
}

export type SpeechProviderStatus = 'idle' | 'starting' | 'listening' | 'stopping' | 'stopped' | 'error' | 'termination-unconfirmed'
export type SpeechProviderErrorCode =
  | 'unsupported'
  | 'permission-denied'
  | 'microphone-unavailable'
  | 'no-speech'
  | 'network'
  | 'language-not-supported'
  | 'service-error'
  | 'aborted'
  | 'unknown'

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
  readonly id?: string
  start(handlers: SpeechProviderHandlers, options?: SpeechProviderOptions): Promise<void>
  stop(graceMs?: number): void
  /** Return a promise when provider shutdown is asynchronous. */
  abort(): void | Promise<void>
}
