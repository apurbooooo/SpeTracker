import type {
  TranscriptEvent,
  TranscriptKind,
  TranscriptLifecycleSnapshot,
  TranscriptLifecycleUpdate,
  TranscriptRejectionReason,
  TranscriptSegment,
} from './types'

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child)
  }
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
    } catch (error) {
      return this.update(false, 'invalid-event', [], null)
    }
    if (event.sessionId !== this.session) return this.update(false, 'session-mismatch', [], null)

    const key = `${event.segmentId}:${event.revision}:${event.kind}:${event.text}`
    if (this.seenKeys.has(key) || [...this.pending.values()].some((pending) => sameEvent(pending, event))) {
      return this.update(false, 'duplicate-event', [], null)
    }
    const current = this.segmentsById.get(event.segmentId)
    if (current && event.revision < current.revision) return this.update(false, 'stale-revision', [], null)
    if (this.sealed.has(event.segmentId)) return this.update(false, 'sealed-segment', [], null)

    if (event.receiveSequence === undefined) {
      const emitted = this.apply(event)
      this.seenKeys.add(key)
      return this.update(true, 'accepted', [emitted], null)
    }

    if (event.receiveSequence < this.expectedSequence) return this.update(false, 'sequence-regression', [], null)
    if (event.receiveSequence > this.expectedSequence) {
      this.pending.set(event.receiveSequence, event)
      const gap: [number, number] = [this.expectedSequence, event.receiveSequence - 1]
      return this.update(true, 'accepted', [], gap)
    }

    const emitted = [this.apply(event)]
    this.seenKeys.add(key)
    this.expectedSequence += 1
    while (this.pending.has(this.expectedSequence)) {
      const next = this.pending.get(this.expectedSequence)!
      this.pending.delete(this.expectedSequence)
      const nextKey = `${next.segmentId}:${next.revision}:${next.kind}:${next.text}`
      emitted.push(this.apply(next))
      this.seenKeys.add(nextKey)
      this.expectedSequence += 1
    }
    return this.update(true, 'accepted', emitted, this.currentGap())
  }

  recoverSequenceGap(): TranscriptLifecycleUpdate {
    if (this.pending.size === 0) return this.update(false, 'sequence-regression', [], null)
    const nextSequence = Math.min(...this.pending.keys())
    this.expectedSequence = nextSequence
    const pending = this.pending.get(nextSequence)!
    this.pending.delete(nextSequence)
    const emitted = [this.apply(pending)]
    this.seenKeys.add(`${pending.segmentId}:${pending.revision}:${pending.kind}:${pending.text}`)
    this.expectedSequence += 1
    while (this.pending.has(this.expectedSequence)) {
      const next = this.pending.get(this.expectedSequence)!
      this.pending.delete(this.expectedSequence)
      emitted.push(this.apply(next))
      this.seenKeys.add(`${next.segmentId}:${next.revision}:${next.kind}:${next.text}`)
      this.expectedSequence += 1
    }
    return this.update(true, 'accepted', emitted, this.currentGap())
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
    const segments = [...this.segmentsById.values()].sort((a, b) => a.segmentId.localeCompare(b.segmentId))
    return freeze({
      sessionId: this.session,
      expectedReceiveSequence: this.expectedSequence,
      sealedSegmentIds: [...this.sealed].sort(),
      segments: segments.map((segment) => freeze({ ...segment })),
      bufferedCount: this.pending.size,
      sequenceGap: this.currentGap(),
    })
  }

  private apply(event: TranscriptEvent): TranscriptEvent {
    const segment: TranscriptSegment = { ...event }
    this.segmentsById.set(event.segmentId, segment)
    if (event.kind === 'final') this.sealed.add(event.segmentId)
    return event
  }

  private currentGap(): [number, number] | null {
    if (this.pending.size === 0) return null
    const next = Math.min(...this.pending.keys())
    return next > this.expectedSequence ? [this.expectedSequence, next - 1] : null
  }

  private update(accepted: boolean, reason: TranscriptLifecycleUpdate['reason'], emitted: readonly TranscriptEvent[], sequenceGap: readonly [number, number] | null): TranscriptLifecycleUpdate {
    return freeze({ accepted, reason, emitted: [...emitted], bufferedCount: this.pending.size, sequenceGap, snapshot: this.snapshot() })
  }
}
