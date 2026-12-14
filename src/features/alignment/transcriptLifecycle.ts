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

function pushMinHeap(heap: number[], value: number): void {
  heap.push(value)
  let index = heap.length - 1
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2)
    if (heap[parent] <= value) break
    heap[index] = heap[parent]
    index = parent
  }
  heap[index] = value
}

function popMinHeap(heap: number[]): number | undefined {
  if (heap.length === 0) return undefined
  const minimum = heap[0]
  const last = heap.pop()!
  if (heap.length > 0) {
    heap[0] = last
    let index = 0
    while (true) {
      const left = (index * 2) + 1
      const right = left + 1
      let child = index
      if (left < heap.length && heap[left] < heap[child]) child = left
      if (right < heap.length && heap[right] < heap[child]) child = right
      if (child === index) break
      ;[heap[index], heap[child]] = [heap[child], heap[index]]
      index = child
    }
  }
  return minimum
}

function peekMinHeap(heap: number[], pending: ReadonlyMap<number, TranscriptEvent>): number | undefined {
  while (heap.length > 0 && !pending.has(heap[0])) popMinHeap(heap)
  return heap[0]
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
  if (event.kind !== 'interim' && event.kind !== 'final' && event.kind !== 'retract') throw new TranscriptEventValidationError('kind must be interim, final, or retract')
  if (typeof event.text !== 'string') throw new TranscriptEventValidationError('text must be a string')
  if (event.kind === 'retract' && event.text !== '') throw new TranscriptEventValidationError('retraction text must be empty')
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
  private readonly pendingEventKeys = new Set<string>()
  private readonly pendingSequences: number[] = []
  private readonly seenKeys = new Set<string>()
  private expectedSequence = 0
  private cachedSnapshot: TranscriptLifecycleSnapshot | null = null

  constructor(sessionId: string) {
    if (!sessionId.trim()) throw new Error('sessionId is required')
    this.session = sessionId
  }

  get sessionId(): string { return this.session }

  ingest(input: unknown): TranscriptLifecycleUpdate {
    return this.ingestInternal(input, true)
  }

  ingestWithoutSnapshot(input: unknown): Pick<TranscriptLifecycleUpdate, 'accepted' | 'reason' | 'emitted'> {
    return this.ingestInternal(input, false)
  }

  latestInterimSegment(): TranscriptSegment | undefined {
    let latest: TranscriptSegment | undefined
    for (const segment of this.segmentsById.values()) {
      if (segment.kind !== 'interim') continue
      if (!latest || (segment.receiveSequence ?? -1) > (latest.receiveSequence ?? -1)) latest = segment
    }
    return latest
  }

  private ingestInternal(input: unknown, includeSnapshot: boolean): TranscriptLifecycleUpdate {
    let event: TranscriptEvent
    try {
      event = validateTranscriptEvent(input)
    } catch {
      return this.update(false, 'invalid-event', [], [], null, includeSnapshot)
    }
    if (event.sessionId !== this.session) return this.update(false, 'session-mismatch', [], [], null, includeSnapshot)

    const key = this.eventKey(event)
    if (this.seenKeys.has(key) || this.pendingEventKeys.has(key)) {
      return this.update(false, 'duplicate-event', [], [], this.currentGap(), includeSnapshot)
    }
    if (event.receiveSequence !== undefined) {
      const pending = this.pending.get(event.receiveSequence)
      if (pending) return this.update(false, 'sequence-collision', [], [], this.currentGap(), includeSnapshot)
      if (event.receiveSequence < this.expectedSequence) return this.update(false, 'sequence-regression', [], [], null, includeSnapshot)
      if (event.receiveSequence > this.expectedSequence) {
        this.buffer(event, key)
        return this.update(true, 'accepted', [], [], this.makeGap(this.expectedSequence, event.receiveSequence - 1), includeSnapshot)
      }

      const emitted: TranscriptEvent[] = []
      const rejected: TranscriptBufferedRejection[] = []
      const reason = this.applicationRejection(event)
      if (reason) rejected.push(this.rejection(event, reason))
      else {
        emitted.push(this.apply(event))
        this.seenKeys.add(key)
      }
      this.expectedSequence += 1
      this.cachedSnapshot = null
      this.drain(emitted, rejected)
      return this.update(reason === null, reason ?? 'accepted', emitted, rejected, this.currentGap(), includeSnapshot)
    }

    const reason = this.applicationRejection(event)
    if (reason) return this.update(false, reason, [], [], null, includeSnapshot)
    const emitted = [this.apply(event)]
    this.seenKeys.add(key)
    return this.update(true, 'accepted', emitted, [], null, includeSnapshot)
  }

  recoverSequenceGap(): TranscriptLifecycleUpdate {
    const next = peekMinHeap(this.pendingSequences, this.pending)
    if (next === undefined) return this.update(false, 'sequence-regression', [], [], null, true)
    this.expectedSequence = next
    this.cachedSnapshot = null
    const emitted: TranscriptEvent[] = []
    const rejected: TranscriptBufferedRejection[] = []
    this.drain(emitted, rejected)
    return this.update(true, 'accepted', emitted, rejected, this.currentGap(), true)
  }

  reset(sessionId = this.session): TranscriptLifecycleSnapshot {
    if (sessionId !== this.session) throw new Error('A lifecycle cannot reset to another session')
    this.segmentsById.clear()
    this.sealed.clear()
    this.pending.clear()
    this.pendingEventKeys.clear()
    this.pendingSequences.length = 0
    this.seenKeys.clear()
    this.expectedSequence = 0
    this.cachedSnapshot = null
    return this.snapshot()
  }

  snapshot(): TranscriptLifecycleSnapshot {
    if (this.cachedSnapshot) return this.cachedSnapshot
    const segments = Object.freeze([...this.segmentsById.values()])
    this.cachedSnapshot = Object.freeze({
      sessionId: this.session,
      expectedReceiveSequence: this.expectedSequence,
      sealedSegmentIds: Object.freeze([...this.sealed]),
      segments,
      bufferedCount: this.pending.size,
      sequenceGap: this.currentGap(),
    })
    return this.cachedSnapshot
  }

  private eventKey(event: TranscriptEvent): string {
    return `${event.segmentId}:${event.revision}:${event.kind}:${event.text}`
  }

  private buffer(event: TranscriptEvent, key: string): void {
    this.pending.set(event.receiveSequence!, event)
    this.pendingEventKeys.add(key)
    pushMinHeap(this.pendingSequences, event.receiveSequence!)
    this.cachedSnapshot = null
  }

  private applicationRejection(event: TranscriptEvent): 'stale-revision' | 'sealed-segment' | 'revision-conflict' | null {
    const current = this.segmentsById.get(event.segmentId)
    if (current && event.revision < current.revision) return 'stale-revision'
    if (this.sealed.has(event.segmentId)) return 'sealed-segment'
    if (event.kind === 'retract' && current?.kind !== 'interim') return 'stale-revision'
    if (current && event.revision === current.revision && event.text !== current.text) return 'revision-conflict'
    return null
  }

  private drain(emitted: TranscriptEvent[], rejected: TranscriptBufferedRejection[]): void {
    while (true) {
      const sequence = peekMinHeap(this.pendingSequences, this.pending)
      if (sequence === undefined || sequence !== this.expectedSequence) return
      popMinHeap(this.pendingSequences)
      const next = this.pending.get(sequence)!
      this.pending.delete(sequence)
      this.pendingEventKeys.delete(this.eventKey(next))
      const reason = this.applicationRejection(next)
      if (reason) rejected.push(this.rejection(next, reason))
      else {
        emitted.push(this.apply(next))
        this.seenKeys.add(this.eventKey(next))
      }
      this.expectedSequence += 1
    }
  }

  private rejection(event: TranscriptEvent, reason: 'stale-revision' | 'sealed-segment' | 'revision-conflict'): TranscriptBufferedRejection {
    return Object.freeze({ receiveSequence: event.receiveSequence!, segmentId: event.segmentId, revision: event.revision, reason })
  }

  private apply(event: TranscriptEvent): TranscriptEvent {
    if (event.kind === 'retract') this.segmentsById.delete(event.segmentId)
    else this.segmentsById.set(event.segmentId, event)
    if (event.kind === 'final') this.sealed.add(event.segmentId)
    this.cachedSnapshot = null
    return event
  }

  private currentGap(): readonly [number, number] | null {
    const next = peekMinHeap(this.pendingSequences, this.pending)
    return next !== undefined && next > this.expectedSequence ? this.makeGap(this.expectedSequence, next - 1) : null
  }

  private makeGap(start: number, end: number): readonly [number, number] {
    return Object.freeze([start, end]) as readonly [number, number]
  }

  private update(
    accepted: boolean,
    reason: TranscriptLifecycleUpdate['reason'],
    emitted: readonly TranscriptEvent[],
    rejectedBuffered: readonly TranscriptBufferedRejection[],
    sequenceGap: readonly [number, number] | null,
    includeSnapshot = true,
  ): TranscriptLifecycleUpdate {
    return Object.freeze({
      accepted,
      reason,
      emitted: Object.freeze([...emitted]),
      rejectedBuffered: Object.freeze([...rejectedBuffered]),
      bufferedCount: this.pending.size,
      sequenceGap: sequenceGap ? this.makeGap(sequenceGap[0], sequenceGap[1]) : null,
      snapshot: includeSnapshot ? this.snapshot() : undefined as unknown as TranscriptLifecycleSnapshot,
    })
  }
}
