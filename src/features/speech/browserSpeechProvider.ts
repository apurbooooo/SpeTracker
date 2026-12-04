import type { ProviderSpeechEvent, SpeechProvider, SpeechProviderError, SpeechProviderHandlers, SpeechSupport } from './types'

type RecognitionResult = { readonly isFinal: boolean; readonly 0?: { readonly transcript?: string; readonly confidence?: number } }
type RecognitionEvent = { readonly resultIndex: number; readonly results: ArrayLike<RecognitionResult> }
type RecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: RecognitionEvent) => void) | null
  onerror: ((event: { readonly error?: string }) => void) | null
  onend: (() => void) | null
  onstart: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type RecognitionConstructor = new () => RecognitionLike

type SpeechWindow = Window & { readonly SpeechRecognition?: RecognitionConstructor; readonly webkitSpeechRecognition?: RecognitionConstructor }

export function detectSpeechSupport(target: Window = window): SpeechSupport {
  const speechTarget = target as SpeechWindow
  const constructorName = speechTarget.SpeechRecognition ? 'SpeechRecognition' : speechTarget.webkitSpeechRecognition ? 'webkitSpeechRecognition' : null
  return constructorName ? { supported: true, constructorName, reason: null } : {
    supported: false,
    constructorName: null,
    reason: 'This browser does not expose the Web Speech recognition API. Firefox on Linux commonly requires a future provider or a Chromium-based browser.',
  }
}

function providerError(event: { readonly error?: string }): SpeechProviderError {
  const code = event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'permission-denied'
    : event.error === 'audio-capture' ? 'microphone-unavailable'
      : event.error === 'aborted' ? 'aborted' : 'service-error'
  const messages: Record<string, string> = {
    'permission-denied': 'Microphone permission was denied. Allow access in browser settings and try again.',
    'microphone-unavailable': 'The microphone is unavailable. Check the selected input device and try again.',
    aborted: 'Speech recognition was stopped.',
    'service-error': 'The browser speech recognition service reported an error.',
  }
  return { code, message: messages[code], recoverable: code !== 'permission-denied' }
}

export class BrowserSpeechProvider implements SpeechProvider {
  readonly support: SpeechSupport
  private recognition: RecognitionLike | null = null
  private handlers: SpeechProviderHandlers | null = null
  private stopping = false

  constructor(private readonly target: Window = window) { this.support = detectSpeechSupport(target) }

  async start(handlers: SpeechProviderHandlers): Promise<void> {
    if (!this.support.supported) {
      const error: SpeechProviderError = { code: 'unsupported', message: this.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }
      handlers.onError?.(error)
      throw new Error(error.message)
    }
    this.stop()
    const speechTarget = this.target as SpeechWindow
    const Constructor = speechTarget.SpeechRecognition ?? speechTarget.webkitSpeechRecognition!
    const recognition = new Constructor()
    this.recognition = recognition
    this.handlers = handlers
    this.stopping = false
    recognition.continuous = true
    recognition.interimResults = true
    recognition.lang = 'en-US'
    recognition.onstart = () => handlers.onStatus?.('listening')
    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]
        const item = result[0]
        const text = item?.transcript?.trim() ?? ''
        if (!text) continue
        const output: ProviderSpeechEvent = { resultIndex: index, text, kind: result.isFinal ? 'final' : 'interim', confidence: item?.confidence }
        handlers.onResult(output)
      }
    }
    recognition.onerror = (event) => {
      const error = providerError(event)
      handlers.onError?.(error)
      handlers.onStatus?.('error')
    }
    recognition.onend = () => {
      if (this.recognition !== recognition) return
      this.detach(recognition)
      this.recognition = null
      handlers.onEnd?.()
      handlers.onStatus?.(this.stopping ? 'stopped' : 'stopped')
    }
    handlers.onStatus?.('starting')
    recognition.start()
  }

  stop(): void {
    const recognition = this.recognition
    if (!recognition) return
    this.stopping = true
    this.handlers?.onStatus?.('stopping')
    try { recognition.stop() } catch { this.detach(recognition); this.recognition = null }
  }

  abort(): void {
    const recognition = this.recognition
    if (!recognition) return
    this.stopping = true
    try { recognition.abort() } catch { /* already stopped */ }
    this.detach(recognition)
    this.recognition = null
    this.handlers?.onStatus?.('stopped')
    this.handlers = null
  }

  private detach(recognition: RecognitionLike): void {
    recognition.onresult = null
    recognition.onerror = null
    recognition.onend = null
    recognition.onstart = null
    if (this.handlers) this.handlers = null
  }
}
