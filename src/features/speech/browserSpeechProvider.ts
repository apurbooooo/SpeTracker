import type { SpeechProvider, SpeechProviderError, SpeechProviderErrorCode, SpeechProviderHandlers, SpeechProviderOptions, SpeechSupport } from './types'

type RecognitionResult = { readonly isFinal: boolean; readonly 0?: { readonly transcript?: string; readonly confidence?: number } }
type RecognitionEvent = { readonly resultIndex: number; readonly results: ArrayLike<RecognitionResult> }
type RecognitionLike = { continuous: boolean; interimResults: boolean; lang: string; onresult: ((event: RecognitionEvent) => void) | null; onerror: ((event: { readonly error?: string }) => void) | null; onend: (() => void) | null; onstart: (() => void) | null; start: () => void; stop: () => void; abort: () => void }
type RecognitionConstructor = new () => RecognitionLike
type SpeechWindow = Window & { readonly SpeechRecognition?: RecognitionConstructor; readonly webkitSpeechRecognition?: RecognitionConstructor }
type Run = {
  readonly id: number
  readonly recognition: RecognitionLike
  readonly handlers: SpeechProviderHandlers
  readonly ended: Promise<void>
  readonly resolveEnd: () => void
  readonly interimIndexes: Set<number>
  phase: 'running' | 'stopping' | 'aborting' | 'unconfirmed'
  deadline: ReturnType<typeof setTimeout> | null
  terminationError?: Error
}

const STOP_GRACE_MS = 1000
const ABORT_GRACE_MS = 350

export function detectSpeechSupport(target: Window = window): SpeechSupport {
  const speechTarget = target as SpeechWindow
  const constructorName = speechTarget.SpeechRecognition ? 'SpeechRecognition' : speechTarget.webkitSpeechRecognition ? 'webkitSpeechRecognition' : null
  return constructorName
    ? { supported: true, constructorName, reason: null, providerId: 'browser-speech', processingLocality: 'conditional' }
    : { supported: false, constructorName: null, reason: 'This browser does not expose the Web Speech recognition API. Firefox on Linux commonly requires a future provider or a Chromium-based browser.', providerId: 'browser-speech', processingLocality: 'unknown' }
}

function providerError(event: { readonly error?: string }): SpeechProviderError {
  const code: SpeechProviderErrorCode =
    event.error === 'not-allowed' || event.error === 'service-not-allowed'
      ? 'permission-denied'
      : event.error === 'audio-capture'
        ? 'microphone-unavailable'
        : event.error === 'no-speech'
          ? 'no-speech'
          : event.error === 'network'
            ? 'network'
            : event.error === 'language-not-supported'
              ? 'language-not-supported'
              : event.error === 'aborted'
                ? 'aborted'
                : 'service-error'
  const messages: Record<SpeechProviderErrorCode, string> = {
    unsupported: 'Speech recognition is unsupported.',
    'permission-denied': 'Microphone permission was denied. Allow access in browser settings and try again.',
    'microphone-unavailable': 'The microphone is unavailable. Check the selected input device and try again.',
    'no-speech': 'No speech was detected by the browser.',
    network: 'The browser speech recognition service encountered a network error.',
    'language-not-supported': 'The selected recognition language is not supported by this browser.',
    aborted: 'Speech recognition was stopped.',
    'service-error': 'The browser speech recognition service reported an error.',
    unknown: 'Speech recognition encountered an unknown error.',
  }
  return { code, message: messages[code], recoverable: code !== 'permission-denied' && code !== 'language-not-supported' }
}

function cleanupError(message: string): SpeechProviderError { return { code: 'service-error', message, recoverable: true } }

function normalizeRecognitionConfidence(confidence: number | undefined, isFinal: boolean): number | undefined {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return undefined
  // Chromium emits confidence=0 on interim hypotheses before finalization.
  if (!isFinal && confidence === 0) return undefined
  return Math.max(0, Math.min(1, confidence))
}

export class BrowserSpeechProvider implements SpeechProvider {
  readonly id = 'browser-speech'
  readonly support: SpeechSupport
  private active: Run | null = null
  private nextRunId = 0
  private startTicket = 0
  private startQueue: Promise<void> = Promise.resolve()

  constructor(private readonly target: Window = window, private readonly defaultLanguage = 'en-US') { this.support = detectSpeechSupport(target) }

  start(handlers: SpeechProviderHandlers, options?: SpeechProviderOptions): Promise<void> {
    const ticket = ++this.startTicket
    const runStart = this.startQueue.then(() => this.startSerialized(handlers, options, ticket))
    this.startQueue = runStart.catch(() => {})
    return runStart
  }

  private async startSerialized(handlers: SpeechProviderHandlers, options: SpeechProviderOptions | undefined, ticket: number): Promise<void> {
    if (ticket !== this.startTicket) return
    if (!this.support.supported) {
      const error: SpeechProviderError = { code: 'unsupported', message: this.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }
      handlers.onError?.(error); throw new Error(error.message)
    }
    if (this.active) await this.abortRun(this.active)
    if (ticket !== this.startTicket) return
    const speechTarget = this.target as SpeechWindow
    const Constructor = speechTarget.SpeechRecognition ?? speechTarget.webkitSpeechRecognition!
    const recognition = new Constructor()
    let resolveEnd!: () => void
    const ended = new Promise<void>((resolve) => { resolveEnd = resolve })
    const run: Run = { id: ++this.nextRunId, recognition, handlers, ended, resolveEnd, interimIndexes: new Set(), phase: 'running', deadline: null }
    this.active = run
    const active = () => this.isActive(run)
    const acceptsResults = () => active() && (run.phase === 'running' || run.phase === 'stopping')
    const runId = `run-${run.id}`
    const language = options?.language?.trim() || this.defaultLanguage
    const retract = (index: number) => {
      if (!run.interimIndexes.delete(index)) return
      handlers.onResult?.({ runId, resultIndex: index, text: '', kind: 'retract', language, provider: this.id, providerTimestampMs: Date.now() })
    }
    const retractAll = () => { for (const index of [...run.interimIndexes]) retract(index) }
    recognition.continuous = options?.continuous ?? true
    recognition.interimResults = options?.interimResults ?? true
    recognition.lang = language
    recognition.onstart = () => { if (active() && run.phase === 'running') handlers.onStatus?.('listening') }
    recognition.onresult = (event) => {
      if (!acceptsResults() || !Number.isSafeInteger(event.resultIndex) || event.resultIndex < 0) return
      const now = Date.now()
      for (const index of [...run.interimIndexes]) if (index >= event.results.length) retract(index)
      for (let index = event.resultIndex; acceptsResults() && index < event.results.length; index += 1) {
        const result = event.results[index]; const item = result[0]; const text = item?.transcript?.trim() ?? ''
        if (!text) { retract(index); continue }
        if (result.isFinal) run.interimIndexes.delete(index); else run.interimIndexes.add(index)
        const confidence = normalizeRecognitionConfidence(item?.confidence, result.isFinal)
        handlers.onResult?.({
          runId,
          resultIndex: index,
          text,
          kind: result.isFinal ? 'final' : 'interim',
          ...(confidence === undefined ? {} : { confidence }),
          language,
          provider: this.id,
          providerTimestampMs: now,
        })
      }
    }
    recognition.onerror = (event) => {
      if (!acceptsResults()) return
      retractAll()
      handlers.onError?.(providerError(event))
      if (active() && run.phase !== 'unconfirmed') void this.abortRun(run).catch(() => {})
    }
    recognition.onend = () => {
      if (!active()) return
      if (acceptsResults()) retractAll()
      this.finishRun(run)
    }
    handlers.onStatus?.('starting')
    if (!active() || run.phase !== 'running') return
    try { recognition.start() } catch (error) {
      if (active()) {
        void this.abortRun(run).catch(() => {})
      }
      const failure = cleanupError(error instanceof Error ? error.message : 'Could not start speech recognition.')
      handlers.onError?.(failure); throw error
    }
  }

  stop(graceMs = STOP_GRACE_MS): void {
    this.startTicket += 1
    const run = this.active
    if (!run || run.phase !== 'running') return
    run.phase = 'stopping'
    run.handlers.onStatus?.('stopping')
    try { run.recognition.stop() } catch (error) {
      void this.abortRun(run, error instanceof Error ? error.message : 'stop failed').catch(() => {})
      return
    }
    if (this.isActive(run) && run.phase === 'stopping') {
      run.deadline = setTimeout(() => { void this.abortRun(run).catch(() => {}) }, graceMs)
    }
  }

  abort(): Promise<void> {
    this.startTicket += 1
    return this.active ? this.abortRun(this.active) : Promise.resolve()
  }

  private async abortRun(run: Run, stopFailure?: string): Promise<void> {
    if (!this.isActive(run)) return
    if (run.phase === 'unconfirmed') throw run.terminationError
    if (run.phase === 'aborting') return run.ended
    run.phase = 'aborting'
    if (run.deadline !== null) clearTimeout(run.deadline)
    run.deadline = null
    run.handlers.onStatus?.('stopping')
    try {
      run.recognition.abort()
    } catch (error) {
      if (!this.isActive(run)) return
      const detail = error instanceof Error ? error.message : 'abort failed'
      const message = stopFailure ? `Speech recognition could not stop safely: ${stopFailure}; abort also failed: ${detail}` : `Speech recognition abort failed: ${detail}`
      this.markTerminationUnconfirmed(run, message)
      throw run.terminationError
    }
    if (this.isActive(run)) {
      run.deadline = setTimeout(() => {
        run.deadline = null
        this.markTerminationUnconfirmed(run, 'Speech recognition termination was not confirmed after abort.')
      }, ABORT_GRACE_MS)
      if (stopFailure) run.handlers.onError?.(cleanupError(`Speech recognition stop failed; abort was requested: ${stopFailure}`))
    }
    return run.ended
  }

  private markTerminationUnconfirmed(run: Run, message: string): void {
    if (!this.isActive(run) || run.phase === 'unconfirmed') return
    run.phase = 'unconfirmed'
    run.terminationError = new Error(message)
    run.handlers.onStatus?.('termination-unconfirmed')
    run.handlers.onError?.(cleanupError(message))
  }

  private finishRun(run: Run, notify = true): void {
    if (!this.isActive(run)) return
    if (run.deadline !== null) clearTimeout(run.deadline)
    this.active = null
    run.recognition.onresult = null; run.recognition.onerror = null; run.recognition.onend = null; run.recognition.onstart = null
    run.resolveEnd()
    if (notify) { run.handlers.onStatus?.('stopped'); run.handlers.onEnd?.() }
  }

  private isActive(run: Run): boolean { return this.active === run }
}
