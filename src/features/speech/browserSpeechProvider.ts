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
  private runNumber = 0

  constructor(private readonly target: Window = window) { this.support = detectSpeechSupport(target) }

  async start(handlers: SpeechProviderHandlers): Promise<void> {
    if (!this.support.supported) {
      const error: SpeechProviderError = { code: 'unsupported', message: this.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }
      handlers.onError?.(error)
      throw new Error(error.message)
    }
    // A replacement run must not share a microphone or callbacks with the old one.
    this.abort()
    const speechTarget = this.target as SpeechWindow
    const Constructor = speechTarget.SpeechRecognition ?? speechTarget.webkitSpeechRecognition!
    const recognition = new Constructor()
    const runNumber = ++this.runNumber
    const runId = `run-${runNumber}`
    const interimIndexes = new Set<number>()
    this.recognition = recognition
    this.handlers = handlers
    this.stopping = false
    recognition.continuous = true
    recognition.interimResults = true
    recognition.lang = 'en-US'
    const active = () => this.recognition === recognition && this.runNumber === runNumber
    const retract = (index: number) => {
      if (!interimIndexes.delete(index)) return
      handlers.onResult({ runId, resultIndex: index, text: '', kind: 'retract' })
    }
    const retractAll = () => { for (const index of [...interimIndexes]) retract(index) }
    recognition.onstart = () => { if (active()) handlers.onStatus?.('listening') }
    recognition.onresult = (event) => {
      if (!active()) return
      for (const index of [...interimIndexes]) if (index >= event.results.length) retract(index)
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]
        const item = result[0]
        const text = item?.transcript?.trim() ?? ''
        if (!text) { retract(index); continue }
        if (result.isFinal) interimIndexes.delete(index)
        else interimIndexes.add(index)
        const output: ProviderSpeechEvent = { runId, resultIndex: index, text, kind: result.isFinal ? 'final' : 'interim', confidence: item?.confidence }
        handlers.onResult(output)
      }
    }
    recognition.onerror = (event) => {
      if (!active()) return
      if (this.stopping && event.error === 'aborted') return
      retractAll()
      const error = providerError(event)
      handlers.onError?.(error)
      handlers.onStatus?.('error')
    }
    recognition.onend = () => {
      if (!active()) return
      retractAll()
      this.detach(recognition)
      this.recognition = null
      handlers.onEnd?.()
      handlers.onStatus?.('stopped')
    }
    handlers.onStatus?.('starting')
    try { recognition.start() } catch (error) {
      if (active()) { try { recognition.abort() } catch { /* service never started */ }; this.detach(recognition); this.recognition = null }
      throw error
    }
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
