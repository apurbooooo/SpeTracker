import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdaptiveAlignmentEngine, prepareScript } from '../alignment'
import type { AlignmentState, ScriptDocument } from '../alignment'
import { BrowserSpeechProvider, TranscriptAdapter } from '../speech/speechProvider'
import type { SpeechProvider, SpeechProviderError, SpeechProviderStatus } from '../speech/types'

export type PresentationSessionStatus = 'idle' | 'starting' | 'listening' | 'reconnecting' | 'paused' | 'stopping' | 'stopped' | 'error' | 'unsupported'
export type PresentationSessionSnapshot = { readonly status: PresentationSessionStatus; readonly providerStatus: SpeechProviderStatus; readonly error: SpeechProviderError | null; readonly alignment: AlignmentState; readonly startedAt: number | null; readonly elapsedSeconds: number }
export type PresentationSessionOptions = { readonly provider?: SpeechProvider; readonly language?: string }

const STOP_GRACE_MS = 1000
const FINISH_GRACE_MS = 1200
const INITIAL_RETRY_MS = 500
const MAX_RETRY_MS = 4000
const MAX_RETRIES = 5

type RunIntent = 'listen' | 'pause' | 'stop' | 'finish' | 'failure' | 'reset' | 'dispose'
type SessionRun = {
  intent: RunIntent
  readonly done: Promise<void>
  readonly resolve: () => void
  deadline: ReturnType<typeof setTimeout> | null
  aborting: boolean
  failure: SpeechProviderError | null
}

function isRetryable(error: SpeechProviderError): boolean {
  return error.recoverable && (error.code === 'no-speech' || error.code === 'network')
}

export class PresentationSessionController {
  readonly document: ScriptDocument
  readonly engine: AdaptiveAlignmentEngine
  readonly adapter: TranscriptAdapter
  private snapshotValue: PresentationSessionSnapshot
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryCount = 0
  private run: SessionRun | null = null
  private unconfirmedRun: SessionRun | null = null
  private startRequest = 0
  private finishPromise: Promise<PresentationSessionSnapshot> | null = null
  private disposed = false
  private activeSince: number | null = null
  private accumulatedMs = 0
  private language: string

  constructor(
    text: string,
    sessionId: string,
    private readonly provider: SpeechProvider = new BrowserSpeechProvider(),
    language = 'en-US',
  ) {
    this.language = language.trim() || 'en-US'
    this.document = prepareScript(`script-${sessionId}`, `revision-${sessionId}`, text)
    this.engine = new AdaptiveAlignmentEngine(this.document, sessionId, { onSequenceRecovery: () => this.update({}) })
    this.adapter = new TranscriptAdapter(sessionId, provider.id ?? provider.support.providerId ?? 'browser-speech', this.language)
    this.snapshotValue = { status: provider.support.supported ? 'idle' : 'unsupported', providerStatus: 'idle', error: provider.support.supported ? null : { code: 'unsupported', message: provider.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }, alignment: this.engine.currentState, startedAt: null, elapsedSeconds: 0 }
  }

  get snapshot(): PresentationSessionSnapshot { return this.snapshotValue }
  get supported(): boolean { return this.provider.support.supported }
  setLanguage(language: string): void {
    this.language = language.trim() || 'en-US'
    this.adapter.setLanguage(this.language)
  }

  subscribe(listener: () => void): () => void {
    // React StrictMode can replay the subscription and cleanup on the same controller.
    if (this.disposed) { this.disposed = false; this.reset() }
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async start(): Promise<void> {
    if (!this.supported || this.disposed || this.finishPromise || this.run?.intent === 'listen') return
    this.cancelRetry()
    const request = ++this.startRequest
    const prior = this.run
    if (prior) {
      prior.intent = 'stop'
      this.forceAbort(prior)
      await prior.done
    }
    if (request === this.startRequest && !this.disposed) await this.beginRun()
  }

  pause(): void {
    if (!['starting', 'listening', 'reconnecting'].includes(this.snapshotValue.status) || this.disposed) return
    this.cancelRetry()
    const run = this.run
    this.stopTimer()
    this.clearTentative()
    this.update({ status: 'paused' })
    if (run) this.requestStop(run, 'pause', STOP_GRACE_MS)
  }

  async resume(): Promise<void> {
    if (this.snapshotValue.status === 'paused') await this.start()
  }

  stop(): void {
    if (!this.supported || this.disposed || this.snapshotValue.status === 'idle') return
    this.cancelRetry()
    this.stopTimer()
    this.clearTentative()
    if (!this.run) { this.update({ status: 'stopped' }); return }
    this.update({ status: 'stopping' })
    this.requestStop(this.run, 'stop', STOP_GRACE_MS)
  }

  finish(timeoutMs = FINISH_GRACE_MS): Promise<PresentationSessionSnapshot> {
    if (this.finishPromise) return this.finishPromise
    if (!this.supported || this.disposed || this.snapshotValue.status === 'idle') return Promise.resolve(this.snapshotValue)
    this.cancelRetry()
    this.stopTimer()
    const run = this.run
    if (!run) {
      this.update({ status: 'stopped' })
      return Promise.resolve(this.snapshotValue)
    }
    // Only an explicit finish from a live run collects the final result
    // generated by stop(). Pause and Stop always fence transcript events.
    const intent = run.intent === 'listen' ? 'finish' : 'stop'
    this.finishPromise = run.done.then(() => {
      this.finishPromise = null
      return this.snapshotValue
    })
    this.update({ status: 'stopping' })
    this.requestStop(run, intent, timeoutMs)
    return this.finishPromise
  }

  reset(): void {
    if (this.disposed) return
    this.cancelRetry()
    this.stopTimer()
    const run = this.run
    if (run) { run.intent = 'reset'; this.forceAbort(run) }
    this.engine.reset()
    this.adapter.reset()
    this.accumulatedMs = 0
    const providerStatus = run ? this.snapshotValue.providerStatus
      : this.snapshotValue.providerStatus === 'termination-unconfirmed' ? 'termination-unconfirmed' : 'idle'
    this.update({ status: this.supported ? 'idle' : 'unsupported', providerStatus, elapsedSeconds: 0, startedAt: null, error: null })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelRetry()
    this.stopTimer()
    this.engine.cancelPendingSequenceRecovery()
    this.listeners.clear()
    if (this.run) { this.run.intent = 'dispose'; this.forceAbort(this.run) }
  }

  private async beginRun(retrying = false): Promise<void> {
    if (this.run || this.disposed) return
    let resolve!: () => void
    const done = new Promise<void>((settle) => { resolve = settle })
    const run: SessionRun = { intent: 'listen', done, resolve, deadline: null, aborting: false, failure: null }
    this.run = run
    this.update({ status: retrying ? 'reconnecting' : 'starting', providerStatus: 'starting', error: null })
    try {
      await this.provider.start({
        onResult: (raw) => {
          if (this.run !== run || (run.intent !== 'listen' && run.intent !== 'finish')) return
          const event = this.adapter.adapt(raw)
          if (!event) return
          if (event.kind !== 'retract' && run.intent === 'listen') this.retryCount = 0
          this.engine.ingest(event)
          this.update({})
        },
        onStatus: (status) => {
          if (this.run !== run) return
          if (status === 'listening' && run.intent === 'listen' && this.activeSince === null) {
            this.activeSince = Date.now()
            this.startTimer()
            this.update({ status: 'listening', providerStatus: status, startedAt: this.snapshotValue.startedAt ?? this.activeSince })
          } else if (status !== 'listening' && (status !== 'starting' || run.intent === 'listen')) {
            this.update({ providerStatus: status })
          }
        },
        onError: (error) => {
          if (this.run !== run) return
          if (this.snapshotValue.providerStatus === 'termination-unconfirmed') {
            this.update({ error: run.failure ?? error })
            this.completeRun(run, false)
            return
          }
          if (run.intent !== 'listen') return
          run.intent = 'failure'
          run.failure = error
          this.stopTimer()
          this.clearTentative()
          this.update({ status: isRetryable(error) ? 'reconnecting' : error.code === 'unsupported' ? 'unsupported' : 'error', error })
          this.forceAbort(run)
        },
        onEnd: () => this.completeRun(run),
      }, { language: this.language })
    } catch (error) {
      if (this.run !== run || run.intent !== 'listen') return
      run.intent = 'failure'
      run.failure = { code: 'unknown', message: error instanceof Error ? error.message : 'Could not start speech recognition.', recoverable: false }
      this.forceAbort(run)
    }
  }

  private requestStop(run: SessionRun, intent: 'pause' | 'stop' | 'finish', timeoutMs: number): void {
    const wasListening = run.intent === 'listen'
    run.intent = intent
    if (run.aborting) return
    if (run.deadline !== null) clearTimeout(run.deadline)
    run.deadline = setTimeout(() => this.forceAbort(run), timeoutMs)
    this.update({ providerStatus: 'stopping' })
    if (!wasListening) return
    try { this.provider.stop(timeoutMs) } catch { this.forceAbort(run) }
  }

  private forceAbort(run: SessionRun): void {
    if (this.run !== run || run.aborting) return
    run.aborting = true
    if (run.deadline !== null) clearTimeout(run.deadline)
    run.deadline = null
    this.update({ providerStatus: 'stopping' })
    try {
      const abort = this.provider.abort()
      if (abort) void abort.then(() => this.completeRun(run), (error: unknown) => this.abortFailed(run, error))
      else this.completeRun(run)
    } catch (error) {
      this.abortFailed(run, error)
    }
  }

  private abortFailed(run: SessionRun, error: unknown): void {
    if (this.run !== run) return
    this.update({ error: run.failure ?? { code: 'service-error', message: error instanceof Error ? error.message : 'Speech recognition could not be stopped.', recoverable: false } })
    this.completeRun(run, false)
  }

  private completeRun(run: SessionRun, terminated = true): void {
    if (terminated && this.unconfirmedRun === run) {
      this.unconfirmedRun = null
      if (!this.run) {
        this.update({ providerStatus: 'stopped' })
        if ((run.intent === 'listen' || run.intent === 'failure') && (!run.failure || isRetryable(run.failure))) this.scheduleRetry(run.failure)
      }
    }
    if (this.run !== run) return
    this.run = null
    if (!terminated) this.unconfirmedRun ??= run
    if (run.deadline !== null) clearTimeout(run.deadline)
    run.resolve()
    this.stopTimer()
    if (run.intent === 'listen' || run.intent === 'finish') this.clearTentative()
    this.update({ providerStatus: terminated ? 'stopped' : 'termination-unconfirmed' })
    if (run.intent === 'listen' || run.intent === 'failure') {
      if (terminated && (!run.failure || isRetryable(run.failure))) this.scheduleRetry(run.failure)
      else this.update({
        status: run.failure?.code === 'unsupported' ? 'unsupported' : 'error',
        error: run.failure ?? this.snapshotValue.error,
      })
    } else if (run.intent === 'stop' || run.intent === 'finish') this.update({ status: 'stopped' })
  }

  private scheduleRetry(error: SpeechProviderError | null): void {
    if (this.retryCount >= MAX_RETRIES) {
      this.update({ status: 'error', error: { code: error?.code ?? 'service-error', message: 'Speech recognition could not reconnect after five attempts. Start listening to try again.', recoverable: true } })
      return
    }
    const delay = Math.min(INITIAL_RETRY_MS * 2 ** this.retryCount, MAX_RETRY_MS)
    this.retryCount += 1
    this.update({ status: 'reconnecting', error })
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.disposed && this.snapshotValue.status === 'reconnecting') void this.beginRun(true)
    }, delay)
  }

  private cancelRetry(): void {
    this.startRequest += 1
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retryCount = 0
  }

  private clearTentative(): void {
    for (const event of this.adapter.retractInterims()) this.engine.ingest(event)
    this.engine.discardTentative()
    this.engine.cancelPendingSequenceRecovery()
  }

  private startTimer(): void {
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = setInterval(() => {
      const elapsedSeconds = Math.floor((this.accumulatedMs + (this.activeSince === null ? 0 : Date.now() - this.activeSince)) / 1000)
      if (elapsedSeconds !== this.snapshotValue.elapsedSeconds) this.update({ elapsedSeconds })
    }, 1000)
  }

  private stopTimer(): void {
    if (this.activeSince !== null) {
      this.accumulatedMs += Date.now() - this.activeSince
      this.activeSince = null
    }
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    const elapsedSeconds = Math.floor(this.accumulatedMs / 1000)
    if (elapsedSeconds !== this.snapshotValue.elapsedSeconds) this.update({ elapsedSeconds })
  }

  private update(changes: Partial<PresentationSessionSnapshot>): void {
    this.snapshotValue = { ...this.snapshotValue, ...changes, alignment: this.engine.currentState }
    if (!this.disposed) for (const listener of this.listeners) listener()
  }
}

export function usePresentationSession(text: string, optionsOrProvider?: SpeechProvider | PresentationSessionOptions) {
  const suppliedProvider = optionsOrProvider && 'start' in optionsOrProvider ? optionsOrProvider : optionsOrProvider?.provider
  const provider = useMemo(() => suppliedProvider ?? new BrowserSpeechProvider(), [suppliedProvider])
  const language = optionsOrProvider && !('start' in optionsOrProvider) ? optionsOrProvider.language : undefined
  const sessionId = useMemo(() => crypto.randomUUID(), [text])
  const controller = useMemo(() => new PresentationSessionController(text, sessionId, provider, language), [text, sessionId, provider])
  useEffect(() => { if (language) controller.setLanguage(language) }, [controller, language])
  const [, forceUpdate] = useState(0)
  useEffect(() => controller.subscribe(() => forceUpdate((value) => value + 1)), [controller])
  useEffect(() => () => controller.dispose(), [controller])
  const start = useCallback(() => controller.start(), [controller]); const pause = useCallback(() => controller.pause(), [controller]); const resume = useCallback(() => controller.resume(), [controller]); const stop = useCallback(() => controller.stop(), [controller]); const finish = useCallback(() => controller.finish(), [controller]); const reset = useCallback(() => controller.reset(), [controller])
  return { ...controller.snapshot, document: controller.document, start, pause, resume, stop, finish, reset, supported: controller.supported }
}
