import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdaptiveAlignmentEngine, prepareScript } from '../alignment'
import type { AlignmentState, ScriptDocument } from '../alignment'
import { BrowserSpeechProvider, TranscriptAdapter } from '../speech/speechProvider'
import type { SpeechProvider, SpeechProviderError, SpeechProviderStatus } from '../speech/types'

export type PresentationSessionStatus = 'idle' | 'starting' | 'listening' | 'paused' | 'stopping' | 'stopped' | 'error' | 'unsupported'
export type PresentationSessionSnapshot = { readonly status: PresentationSessionStatus; readonly providerStatus: SpeechProviderStatus; readonly error: SpeechProviderError | null; readonly alignment: AlignmentState; readonly startedAt: number | null; readonly elapsedSeconds: number }
export type PresentationSessionOptions = { readonly provider?: SpeechProvider; readonly language?: string }

const STOP_GRACE_MS = 1000
const FINISH_GRACE_MS = 1200

export class PresentationSessionController {
  readonly document: ScriptDocument
  readonly engine: AdaptiveAlignmentEngine
  readonly adapter: TranscriptAdapter
  private snapshotValue: PresentationSessionSnapshot
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private stopDeadline: ReturnType<typeof setTimeout> | null = null
  private finishDeadline: ReturnType<typeof setTimeout> | null = null
  private finishPromise: Promise<PresentationSessionSnapshot> | null = null
  private finishResolver: (() => void) | null = null
  private generation = 0
  private disposed = false
  private activeSince: number | null = null
  private accumulatedMs = 0
  private preserveOnStart = false
  private language: string

  constructor(
    text: string,
    private readonly sessionId: string,
    private readonly provider: SpeechProvider = new BrowserSpeechProvider(),
    language = 'en-US',
  ) {
    this.language = language.trim() || 'en-US'
    this.document = prepareScript(`script-${sessionId}`, `revision-${sessionId}`, text)
    this.engine = new AdaptiveAlignmentEngine(this.document, sessionId)
    this.adapter = new TranscriptAdapter(sessionId, provider.id ?? provider.support.providerId ?? 'browser-speech', this.language)
    this.snapshotValue = { status: provider.support.supported ? 'idle' : 'unsupported', providerStatus: 'idle', error: provider.support.supported ? null : { code: 'unsupported', message: provider.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }, alignment: this.engine.currentState, startedAt: null, elapsedSeconds: 0 }
  }

  get snapshot(): PresentationSessionSnapshot { return this.snapshotValue }
  get supported(): boolean { return this.provider.support.supported }
  setLanguage(language: string): void {
    const normalized = language.trim() || 'en-US'
    this.language = normalized
    this.adapter.setLanguage(normalized)
  }
  subscribe(listener: () => void): () => void { if (this.disposed) { this.disposed = false; this.reset() }; this.listeners.add(listener); return () => this.listeners.delete(listener) }

  async start(): Promise<void> {
    if (!this.supported || this.disposed || this.finishPromise || this.snapshotValue.status === 'starting' || this.snapshotValue.status === 'listening') return
    if (this.snapshotValue.status === 'paused') { await this.resume(); return }
    this.invalidateRun()
    if (!this.preserveOnStart) { this.engine.reset(); this.adapter.reset(); this.accumulatedMs = 0; this.update({ elapsedSeconds: 0, startedAt: null }) }
    this.preserveOnStart = false
    await this.beginRun()
  }

  pause(): void {
    if (this.snapshotValue.status !== 'listening') return
    this.stopTimer(); this.update({ status: 'paused' }); this.provider.stop()
  }

  async resume(): Promise<void> { if (this.snapshotValue.status !== 'paused' || this.disposed) return; this.invalidateRun(); await this.beginRun() }

  stop(): void {
    if (!this.supported || this.disposed || this.snapshotValue.status === 'unsupported' || this.snapshotValue.status === 'stopped' || this.snapshotValue.status === 'idle') return
    this.preserveOnStart = false; this.stopTimer()
    if (this.snapshotValue.status === 'paused' || this.snapshotValue.status === 'error') { this.invalidateRun(); this.update({ status: 'stopped', providerStatus: 'stopped' }); return }
    if (this.snapshotValue.status === 'stopping') return
    this.update({ status: 'stopping', providerStatus: 'stopping' }); this.provider.stop()
    if (this.snapshot.status !== 'stopping') return
    this.stopDeadline = setTimeout(() => { if (this.snapshotValue.status !== 'stopping') return; this.invalidateRun(); this.update({ status: 'stopped', providerStatus: 'stopped' }) }, STOP_GRACE_MS)
  }

  finish(timeoutMs = FINISH_GRACE_MS): Promise<PresentationSessionSnapshot> {
    if (this.finishPromise) return this.finishPromise
    if (!this.supported || this.disposed || this.snapshotValue.status === 'unsupported' || this.snapshotValue.status === 'idle' || this.snapshotValue.status === 'stopped') return Promise.resolve(this.snapshotValue)
    this.preserveOnStart = false; this.stopTimer()
    if (this.snapshotValue.status === 'paused' || this.snapshotValue.status === 'error') {
      this.invalidateRun()
      this.update({ status: 'stopped', providerStatus: 'stopped' })
      return Promise.resolve(this.snapshotValue)
    }
    this.update({ status: 'stopping', providerStatus: 'stopping' })
    this.finishPromise = new Promise<PresentationSessionSnapshot>((resolve) => {
      let settled = false
      const settle = () => {
        if (settled) return; settled = true
        this.clearDeadlines()
        this.finishResolver = null
        this.finishPromise = null
        this.stopTimer()
        this.update({ status: 'stopped', providerStatus: 'stopped' })
        resolve(this.snapshotValue)
      }
      this.finishResolver = settle
      this.finishDeadline = setTimeout(() => { this.provider.abort(); this.invalidateRun(); settle() }, timeoutMs)
      this.provider.stop()
    })
    return this.finishPromise
  }

  reset(): void {
    if (this.disposed) return
    this.clearDeadlines()
    this.finishPromise = null; this.finishResolver = null; this.invalidateRun(); this.engine.reset(); this.adapter.reset(); this.accumulatedMs = 0; this.preserveOnStart = false
    this.update({ status: this.supported ? 'idle' : 'unsupported', providerStatus: 'idle', elapsedSeconds: 0, startedAt: null, error: null })
  }

  dispose(): void { if (this.disposed) return; this.disposed = true; this.clearDeadlines(); this.finishPromise = null; this.finishResolver = null; this.invalidateRun(); this.listeners.clear() }

  private async beginRun(): Promise<void> {
    const generation = ++this.generation
    const current = () => !this.disposed && this.generation === generation
    this.update({ status: 'starting', providerStatus: 'starting', error: null })
    try {
      await this.provider.start({
        onResult: (raw) => { if (!current()) return; const event = this.adapter.adapt(raw); if (!event) return; this.engine.ingest(event); this.update({}) },
        onStatus: (status) => {
          if (!current()) return
          if (status === 'listening' && this.snapshotValue.status === 'starting') { if (this.snapshotValue.startedAt === null) this.update({ startedAt: Date.now() }); this.activeSince = Date.now(); this.startTimer(); this.update({ status: 'listening', providerStatus: status }) }
          else this.update({ providerStatus: status })
        },
        onError: (error) => {
          if (!current()) return
          this.stopTimer(); this.preserveOnStart = error.recoverable
          this.update({ status: error.code === 'unsupported' ? 'unsupported' : 'error', providerStatus: 'error', error })
          if (this.finishPromise) this.finishResolver?.()
          else this.invalidateRun()
        },
        onEnd: () => {
          if (!current()) return
          this.stopTimer(); const previous = this.snapshotValue.status; this.preserveOnStart = previous !== 'stopping' && previous !== 'paused'
          if (this.stopDeadline) clearTimeout(this.stopDeadline); this.stopDeadline = null
          this.update({ status: previous === 'paused' ? 'paused' : 'stopped', providerStatus: 'stopped' }); this.finishResolver?.()
        },
      }, { language: this.language })
    } catch (error) {
      if (!current()) return
      this.stopTimer(); this.preserveOnStart = true; this.invalidateRun(); this.update({ status: 'error', providerStatus: 'error', error: { code: 'unknown', message: error instanceof Error ? error.message : 'Could not start speech recognition.', recoverable: true } })
    }
  }

  private clearDeadlines(): void {
    if (this.stopDeadline) clearTimeout(this.stopDeadline); this.stopDeadline = null
    if (this.finishDeadline) clearTimeout(this.finishDeadline); this.finishDeadline = null
  }
  private startTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => {
      const elapsedSeconds = Math.floor((this.accumulatedMs + (this.activeSince === null ? 0 : Date.now() - this.activeSince)) / 1000)
      if (elapsedSeconds !== this.snapshotValue.elapsedSeconds) this.update({ elapsedSeconds })
    }, 1000)
  }
  private stopTimer(): void { if (this.activeSince !== null) { this.accumulatedMs += Date.now() - this.activeSince; this.activeSince = null }; if (this.timer) clearInterval(this.timer); this.timer = null; const elapsedSeconds = Math.floor(this.accumulatedMs / 1000); if (elapsedSeconds !== this.snapshotValue.elapsedSeconds) this.update({ elapsedSeconds }) }
  private invalidateRun(): void { this.generation += 1; this.clearDeadlines(); this.stopTimer(); this.provider.abort() }
  private update(changes: Partial<PresentationSessionSnapshot>): void { this.snapshotValue = { ...this.snapshotValue, ...changes, alignment: this.engine.currentState }; if (!this.disposed) for (const listener of this.listeners) listener() }
}

export function usePresentationSession(text: string, optionsOrProvider?: SpeechProvider | PresentationSessionOptions) {
  const provider = optionsOrProvider && 'start' in optionsOrProvider ? optionsOrProvider : optionsOrProvider?.provider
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
