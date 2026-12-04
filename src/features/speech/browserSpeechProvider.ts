import type { ProviderSpeechEvent, SpeechProvider, SpeechProviderError, SpeechProviderHandlers, SpeechProviderStatus, SpeechSupport } from './types'

type RecognitionResult = { readonly isFinal: boolean; readonly 0?: { readonly transcript?: string; readonly confidence?: number } }
type RecognitionEvent = { readonly resultIndex: number; readonly results: ArrayLike<RecognitionResult> }
type RecognitionLike = { continuous: boolean; interimResults: boolean; lang: string; onresult: ((event: RecognitionEvent) => void) | null; onerror: ((event: { readonly error?: string }) => void) | null; onend: (() => void) | null; onstart: (() => void) | null; start: () => void; stop: () => void; abort: () => void }
type RecognitionConstructor = new () => RecognitionLike
type SpeechWindow = Window & { readonly SpeechRecognition?: RecognitionConstructor; readonly webkitSpeechRecognition?: RecognitionConstructor }
type Run = { readonly id: number; readonly recognition: RecognitionLike; readonly handlers: SpeechProviderHandlers; readonly ended: Promise<void>; resolveEnd: () => void; endNotified: boolean; readonly interimIndexes: Set<number> }

const TERMINATION_TIMEOUT_MS = 350

export function detectSpeechSupport(target: Window = window): SpeechSupport {
  const speechTarget = target as SpeechWindow
  const constructorName = speechTarget.SpeechRecognition ? 'SpeechRecognition' : speechTarget.webkitSpeechRecognition ? 'webkitSpeechRecognition' : null
  return constructorName ? { supported: true, constructorName, reason: null } : { supported: false, constructorName: null, reason: 'This browser does not expose the Web Speech recognition API. Firefox on Linux commonly requires a future provider or a Chromium-based browser.' }
}

function providerError(event: { readonly error?: string }): SpeechProviderError {
  const code = event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'permission-denied' : event.error === 'audio-capture' ? 'microphone-unavailable' : event.error === 'aborted' ? 'aborted' : 'service-error'
  const messages: Record<string, string> = { 'permission-denied': 'Microphone permission was denied. Allow access in browser settings and try again.', 'microphone-unavailable': 'The microphone is unavailable. Check the selected input device and try again.', aborted: 'Speech recognition was stopped.', 'service-error': 'The browser speech recognition service reported an error.' }
  return { code, message: messages[code], recoverable: code !== 'permission-denied' }
}

function cleanupError(message: string): SpeechProviderError { return { code: 'service-error', message, recoverable: true } }

export class BrowserSpeechProvider implements SpeechProvider {
  readonly support: SpeechSupport
  private active: Run | null = null
  private nextRunId = 0

  constructor(private readonly target: Window = window) { this.support = detectSpeechSupport(target) }

  async start(handlers: SpeechProviderHandlers): Promise<void> {
    if (!this.support.supported) {
      const error: SpeechProviderError = { code: 'unsupported', message: this.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }
      handlers.onError?.(error); throw new Error(error.message)
    }
    if (this.active) await this.terminate(this.active, 'abort')
    const speechTarget = this.target as SpeechWindow
    const Constructor = speechTarget.SpeechRecognition ?? speechTarget.webkitSpeechRecognition!
    const recognition = new Constructor()
    let resolveEnd!: () => void
    const ended = new Promise<void>((resolve) => { resolveEnd = resolve })
    const run: Run = { id: ++this.nextRunId, recognition, handlers, ended, resolveEnd, endNotified: false, interimIndexes: new Set() }
    this.active = run
    const active = () => this.isActive(run)
    const runId = `run-${run.id}`
    const retract = (index: number) => { if (!run.interimIndexes.delete(index)) return; handlers.onResult?.({ runId, resultIndex: index, text: '', kind: 'retract' }) }
    const retractAll = () => { for (const index of [...run.interimIndexes]) retract(index) }
    recognition.continuous = true; recognition.interimResults = true; recognition.lang = 'en-US'
    recognition.onstart = () => { if (active()) handlers.onStatus?.('listening') }
    recognition.onresult = (event) => {
      if (!active()) return
      for (const index of [...run.interimIndexes]) if (index >= event.results.length) retract(index)
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]; const item = result[0]; const text = item?.transcript?.trim() ?? ''
        if (!text) { retract(index); continue }
        if (result.isFinal) run.interimIndexes.delete(index); else run.interimIndexes.add(index)
        handlers.onResult?.({ runId, resultIndex: index, text, kind: result.isFinal ? 'final' : 'interim', confidence: item?.confidence })
      }
    }
    recognition.onerror = (event) => {
      if (!active()) return
      if (event.error === 'aborted') return
      retractAll(); handlers.onError?.(providerError(event)); handlers.onStatus?.('error'); this.finishRun(run, false)
    }
    recognition.onend = () => { if (!active()) return; this.finishRun(run) }
    handlers.onStatus?.('starting')
    try { recognition.start() } catch (error) {
      if (active()) {
        try { recognition.abort() } catch { /* service never started */ }
        this.finishRun(run, false)
      }
      const failure = cleanupError(error instanceof Error ? error.message : 'Could not start speech recognition.')
      handlers.onError?.(failure); throw error
    }
  }

  stop(): void {
    const run = this.active
    if (!run) return
    run.handlers.onStatus?.('stopping')
    try { run.recognition.stop() } catch (error) {
      try { run.recognition.abort() } catch (abortError) {
        run.handlers.onError?.(cleanupError(`Speech recognition could not stop safely: ${error instanceof Error ? error.message : 'stop failed'}; abort also failed: ${abortError instanceof Error ? abortError.message : 'abort failed'}`))
        this.finishRun(run, false); return
      }
      run.handlers.onError?.(cleanupError(`Speech recognition stop failed; abort cleanup was attempted: ${error instanceof Error ? error.message : 'stop failed'}`))
      this.scheduleTerminationFallback(run)
    }
  }

  abort(): void {
    const run = this.active
    if (!run) return
    try { run.recognition.abort() } catch (error) { run.handlers.onError?.(cleanupError(`Speech recognition abort failed: ${error instanceof Error ? error.message : 'abort failed'}`)); this.finishRun(run, false); return }
    this.scheduleTerminationFallback(run)
  }

  private async terminate(run: Run, method: 'stop' | 'abort'): Promise<void> {
    if (!this.isActive(run)) return
    if (method === 'stop') this.stop(); else this.abort()
    await Promise.race([run.ended, new Promise<void>((resolve) => setTimeout(resolve, TERMINATION_TIMEOUT_MS))])
    if (this.isActive(run)) this.finishRun(run, false)
  }

  private scheduleTerminationFallback(run: Run): void {
    void Promise.race([run.ended, new Promise<void>((resolve) => setTimeout(resolve, TERMINATION_TIMEOUT_MS))]).then(() => { if (this.isActive(run)) this.finishRun(run, false) })
  }

  private finishRun(run: Run, notify = true): void {
    if (run.endNotified) return
    run.endNotified = true
    if (this.active?.id === run.id) this.active = null
    run.recognition.onresult = null; run.recognition.onerror = null; run.recognition.onend = null; run.recognition.onstart = null
    if (notify) { run.handlers.onEnd?.(); run.handlers.onStatus?.('stopped') }
    run.resolveEnd()
  }

  private isActive(run: Run): boolean { return this.active?.id === run.id && !run.endNotified }
}
