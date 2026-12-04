import type {
  TranscriptEvent,
  TranscriptLifecycleSnapshot,
  TranscriptLifecycleUpdate,
  TranscriptRejectionReason,
  TranscriptBufferedRejection,
  TranscriptSegment,
} from './types'

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) Object.freeze(value)
  return value
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isOptionalFiniteNumber(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value))
}

export class TranscriptEventValidationError extends Error {
  readonly code = 'invalid-event'
  constructor(message: string) {
    super(message)
    this.name = 'TranscriptEventValidationError'
  }
}

export function validateTranscriptEvent(value: unknown): TranscriptEvent {
  if (!value || typeof value !== 'object') throw new TranscriptEventValidationError('Transcript event must be an object')
  const event = value as Record<string, unknown>
  if (typeof event.sessionId !== 'string' || !event.sessionId.trim()) throw new TranscriptEventValidationError('sessionId is required')
  if (typeof event.segmentId !== 'string' || !event.segmentId.trim()) throw new TranscriptEventValidationError('segmentId is required')
  if (!Number.isInteger(event.revision) || (event.revision as number) < 0) throw new TranscriptEventValidationError('revision must be a non-negative integer')
  if (event.kind !== 'interim' && event.kind !== 'final') throw new TranscriptEventValidationError('kind must be interim or final')
  if (typeof event.text !== 'string') throw new TranscriptEventValidationError('text must be a string')
  if (!isOptionalString(event.language) || !isOptionalString(event.provider)) throw new TranscriptEventValidationError('language and provider must be strings')
  if (!isOptionalFiniteNumber(event.providerTimestampMs) || (event.providerTimestampMs !== undefined && (event.providerTimestampMs as number) < 0)) {
    throw new TranscriptEventValidationError('providerTimestampMs must be a non-negative number')
  }
  if (event.receiveSequence !== undefined && (!Number.isInteger(event.receiveSequence) || (event.receiveSequence as number) < 0)) {
    throw new TranscriptEventValidationError('receiveSequence must be a non-negative integer')
  }
  if (!isOptionalFiniteNumber(event.recognitionConfidence) || (event.recognitionConfidence !== undefined && ((event.recognitionConfidence as number) < 0 || (event.recognitionConfidence as number) > 1))) {
    throw new TranscriptEventValidationError('recognitionConfidence must be between 0 and 1')
  }
  return freeze({
    sessionId: event.sessionId,
    segmentId: event.segmentId,
    revision: event.revision,
    kind: event.kind,
    text: event.text,
    ...(event.language === undefined ? {} : { language: event.language }),
    ...(event.provider === undefined ? {} : { provider: event.provider }),
    ...(event.providerTimestampMs === undefined ? {} : { providerTimestampMs: event.providerTimestampMs }),
    ...(event.receiveSequence === undefined ? {} : { receiveSequence: event.receiveSequence }),
    ...(event.recognitionConfidence === undefined ? {} : { recognitionConfidence: event.recognitionConfidence }),
  } as TranscriptEvent)
}

function sameEvent(a: TranscriptEvent, b: TranscriptEvent): boolean {
  return a.sessionId === b.sessionId && a.segmentId === b.segmentId && a.revision === b.revision &&
    a.kind === b.kind && a.text === b.text && a.receiveSequence === b.receiveSequence
}

export class TranscriptLifecycle {
  private readonly session: string
  private readonly segmentsById = new Map<string, TranscriptSegment>()
  private readonly sealed = new Set<string>()
  private readonly pending = new Map<number, TranscriptEvent>()
  private readonly seenKeys = new Set<string>()
  private expectedSequence = 0

  constructor(sessionId: string) {
    if (!sessionId.trim()) throw new Error('sessionId is required')
    this.session = sessionId
  }

  get sessionId(): string { return this.session }

  ingest(input: unknown): TranscriptLifecycleUpdate {
    let event: TranscriptEvent
    try {
      event = validateTranscriptEvent(input)
    } catch {
      return this.update(false, 'invalid-event', [], [], null)
    }
    if (event.sessionId !== this.session) return this.update(false, 'session-mismatch', [], [], null)

    const key = this.eventKey(event)
    if (this.seenKeys.has(key) || [...this.pending.values()].some((pending) => sameEvent(pending, event))) {
      return this.update(false, 'duplicate-event', [], [], this.currentGap())
    }
    const currentReason = this.applicationRejection(event)
    if (currentReason) return this.update(false, currentReason, [], [], this.currentGap())

    if (event.receiveSequence === undefined) {
      const emitted = this.apply(event)
      this.seenKeys.add(key)
      return this.update(true, 'accepted', [emitted], [], null)
    }

    const pending = this.pending.get(event.receiveSequence)
    if (pending) return this.update(false, 'sequence-collision', [], [], this.currentGap())
    if (event.receiveSequence < this.expectedSequence) return this.update(false, 'sequence-regression', [], [], null)
    if (event.receiveSequence > this.expectedSequence) {
      this.pending.set(event.receiveSequence, event)
      return this.update(true, 'accepted', [], [], [this.expectedSequence, event.receiveSequence - 1])
    }

    const emitted: TranscriptEvent[] = [this.apply(event)]
    this.seenKeys.add(key)
    this.expectedSequence += 1
    const rejectedBuffered: TranscriptBufferedRejection[] = []
    this.drain(emitted, rejectedBuffered)
    return this.update(true, 'accepted', emitted, rejectedBuffered, this.currentGap())
  }

  recoverSequenceGap(): TranscriptLifecycleUpdate {
    if (this.pending.size === 0) return this.update(false, 'sequence-regression', [], [], null)
    this.expectedSequence = Math.min(...this.pending.keys())
    const emitted: TranscriptEvent[] = []
    const rejectedBuffered: TranscriptBufferedRejection[] = []
    this.drain(emitted, rejectedBuffered)
    return this.update(true, 'accepted', emitted, rejectedBuffered, this.currentGap())
  }

  reset(sessionId = this.session): TranscriptLifecycleSnapshot {
    if (sessionId !== this.session) throw new Error('A lifecycle cannot reset to another session')
    this.segmentsById.clear()
    this.sealed.clear()
    this.pending.clear()
    this.seenKeys.clear()
    this.expectedSequence = 0
    return this.snapshot()
  }

  snapshot(): TranscriptLifecycleSnapshot {
    // Events are frozen at validation time, so snapshots only need immutable containers.
    const segments = Object.freeze([...this.segmentsById.values()])
    return Object.freeze({
      sessionId: this.session,
      expectedReceiveSequence: this.expectedSequence,
      sealedSegmentIds: Object.freeze([...this.sealed]),
      segments,
      bufferedCount: this.pending.size,
      sequenceGap: this.currentGap(),
    })
  }

  private eventKey(event: TranscriptEvent): string {
    return `${event.segmentId}:${event.revision}:${event.kind}:${event.text}`
  }

  private applicationRejection(event: TranscriptEvent): 'stale-revision' | 'sealed-segment' | null {
    const current = this.segmentsById.get(event.segmentId)
    if (current && event.revision < current.revision) return 'stale-revision'
    if (this.sealed.has(event.segmentId)) return 'sealed-segment'
    return null
  }

  private drain(emitted: TranscriptEvent[], rejected: TranscriptBufferedRejection[]): void {
    while (this.pending.has(this.expectedSequence)) {
      const sequence = this.expectedSequence
      const next = this.pending.get(sequence)!
      this.pending.delete(sequence)
      const reason = this.applicationRejection(next)
      if (reason) {
        rejected.push(Object.freeze({ receiveSequence: sequence, segmentId: next.segmentId, revision: next.revision, reason }))
      } else {
        emitted.push(this.apply(next))
        this.seenKeys.add(this.eventKey(next))
      }
      this.expectedSequence += 1
    }
  }

  private apply(event: TranscriptEvent): TranscriptEvent {
    this.segmentsById.set(event.segmentId, event)
    if (event.kind === 'final') this.sealed.add(event.segmentId)
    return event
  }

  private currentGap(): [number, number] | null {
    if (this.pending.size === 0) return null
    const next = Math.min(...this.pending.keys())
    return next > this.expectedSequence ? [this.expectedSequence, next - 1] : null
  }

  private update(
    accepted: boolean,
    reason: TranscriptLifecycleUpdate['reason'],
    emitted: readonly TranscriptEvent[],
    rejectedBuffered: readonly TranscriptBufferedRejection[],
    sequenceGap: readonly [number, number] | null,
  ): TranscriptLifecycleUpdate {
    return Object.freeze({
      accepted,
      reason,
      emitted: Object.freeze([...emitted]),
      rejectedBuffered: Object.freeze([...rejectedBuffered]),
      bufferedCount: this.pending.size,
      sequenceGap,
      snapshot: this.snapshot(),
    })
  }
}
