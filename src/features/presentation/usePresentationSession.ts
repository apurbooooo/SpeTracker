import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AdaptiveAlignmentEngine, prepareScript } from '../alignment'
import type { AlignmentState } from '../alignment'
import { BrowserSpeechProvider, TranscriptAdapter } from '../speech/speechProvider'
import type { SpeechProvider, SpeechProviderError, SpeechProviderStatus } from '../speech/types'

export type PresentationSessionStatus = 'idle' | 'starting' | 'listening' | 'paused' | 'stopping' | 'stopped' | 'error' | 'unsupported'
export type PresentationSessionSnapshot = {
  readonly status: PresentationSessionStatus
  readonly providerStatus: SpeechProviderStatus
  readonly error: SpeechProviderError | null
  readonly alignment: AlignmentState
  readonly startedAt: number | null
  readonly elapsedSeconds: number
}

export class PresentationSessionController {
  readonly engine: AdaptiveAlignmentEngine
  readonly adapter: TranscriptAdapter
  private snapshotValue: PresentationSessionSnapshot
  private readonly listeners = new Set<() => void>()
  private timer: number | null = null
  private paused = false

  constructor(private readonly text: string, private readonly sessionId: string, private readonly provider: SpeechProvider = new BrowserSpeechProvider()) {
    const document = prepareScript(`script-${sessionId}`, `revision-${sessionId}`, text)
    this.engine = new AdaptiveAlignmentEngine(document, sessionId)
    this.adapter = new TranscriptAdapter(sessionId)
    this.snapshotValue = { status: provider.support.supported ? 'idle' : 'unsupported', providerStatus: 'idle', error: provider.support.supported ? null : { code: 'unsupported', message: provider.support.reason ?? 'Speech recognition is unsupported.', recoverable: false }, alignment: this.engine.currentState, startedAt: null, elapsedSeconds: 0 }
  }

  get snapshot(): PresentationSessionSnapshot { return this.snapshotValue }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  async start(): Promise<void> {
    if (this.snapshotValue.status === 'listening' || this.snapshotValue.status === 'starting') return
    this.paused = false
    this.engine.reset()
    this.adapter.reset()
    this.update({ status: 'starting', error: null, startedAt: Date.now(), elapsedSeconds: 0 })
    try {
      await this.provider.start({
        onResult: (raw) => { const event = this.adapter.adapt(raw); if (!event) return; this.engine.ingest(event); this.emit() },
        onStatus: (status) => { this.update({ providerStatus: status, status: status === 'listening' ? 'listening' : status === 'stopping' ? 'stopping' : this.snapshotValue.status }) },
        onError: (error) => { this.update({ status: error.code === 'unsupported' ? 'unsupported' : 'error', error }) },
        onEnd: () => { if (!this.paused && this.snapshotValue.status === 'listening') this.update({ status: 'stopped', providerStatus: 'stopped' }) },
      })
      this.startTimer()
    } catch (error) {
      if (this.snapshotValue.status !== 'unsupported') this.update({ status: 'error', error: { code: 'unknown', message: error instanceof Error ? error.message : 'Could not start speech recognition.', recoverable: true } })
    }
  }
  pause(): void { if (this.snapshotValue.status !== 'listening') return; this.paused = true; this.provider.stop(); this.stopTimer(); this.update({ status: 'paused', providerStatus: 'stopped' }) }
  async resume(): Promise<void> { if (this.snapshotValue.status !== 'paused') return; this.paused = false; await this.startProviderWithoutReset() }
  stop(): void { this.paused = true; this.provider.stop(); this.provider.abort(); this.stopTimer(); this.update({ status: 'stopped', providerStatus: 'stopped' }) }
  dispose(): void { this.stop(); this.listeners.clear() }

  private async startProviderWithoutReset(): Promise<void> {
    this.update({ status: 'starting', error: null })
    await this.provider.start({
      onResult: (raw) => { const event = this.adapter.adapt(raw); if (!event) return; this.engine.ingest(event); this.emit() },
      onStatus: (status) => this.update({ providerStatus: status, status: status === 'listening' ? 'listening' : this.snapshotValue.status }),
      onError: (error) => this.update({ status: 'error', error }),
      onEnd: () => { if (!this.paused) this.update({ status: 'stopped', providerStatus: 'stopped' }) },
    })
    this.startTimer()
  }
  private startTimer(): void { this.stopTimer(); this.timer = window.setInterval(() => this.update({ elapsedSeconds: this.snapshotValue.startedAt ? Math.floor((Date.now() - this.snapshotValue.startedAt) / 1000) : 0 }), 1000) }
  private stopTimer(): void { if (this.timer !== null) window.clearInterval(this.timer); this.timer = null }
  private update(changes: Partial<PresentationSessionSnapshot>): void { this.snapshotValue = { ...this.snapshotValue, ...changes, alignment: this.engine.currentState }; this.emit() }
  private emit(): void { for (const listener of this.listeners) listener() }
}

export function usePresentationSession(text: string, provider?: SpeechProvider) {
  const sessionId = useMemo(() => crypto.randomUUID(), [text])
  const controller = useMemo(() => new PresentationSessionController(text, sessionId, provider), [text, sessionId, provider])
  const [, forceUpdate] = useState(0)
  useEffect(() => controller.subscribe(() => forceUpdate((value) => value + 1)), [controller])
  useEffect(() => () => controller.dispose(), [controller])
  const start = useCallback(() => controller.start(), [controller])
  const pause = useCallback(() => controller.pause(), [controller])
  const resume = useCallback(() => controller.resume(), [controller])
  const stop = useCallback(() => controller.stop(), [controller])
  return { ...controller.snapshot, start, pause, resume, stop, supported: controller.snapshot.status !== 'unsupported' }
}
