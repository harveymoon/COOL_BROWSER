import { EventEmitter } from 'node:events'

export interface VisitOpened {
  type: 'visit.opened'
  visitId: string
  pageId: string
  canonicalUrl: string
  windowId: number
  webContentsId: number
  parentVisitId: string | null
  at: number
}

export interface VisitClosed {
  type: 'visit.closed'
  visitId: string
  dwellMs: number
  at: number
}

export interface VisitFocused {
  type: 'visit.focused'
  visitId: string
  at: number
}

export interface VisitQueued {
  type: 'visit.queued'
  visitId: string
  pageId: string
  canonicalUrl: string
  parentVisitId: string | null
  /** True when the request collapsed onto an existing queued row. */
  deduped: boolean
  at: number
}

export interface VisitPromoted {
  type: 'visit.promoted'
  /** Queued visit id that was removed. */
  queuedVisitId: string
  /** New active visit id. May be null if opening failed. */
  visitId: string | null
  at: number
}

export interface VisitDequeued {
  type: 'visit.dequeued'
  visitId: string
  at: number
}

export interface NavigationEvent {
  type: 'navigation'
  visitId: string
  fromPageId: string | null
  toPageId: string
  canonicalUrl: string
  trigger: 'link' | 'typed' | 'back' | 'forward' | 'reload' | 'in_page' | 'other'
  at: number
}

export interface PageUpdated {
  type: 'page.updated'
  pageId: string
  fields: ReadonlyArray<'title' | 'favicon' | 'scraped' | 'starred' | 'tags'>
}

export interface SettingsUpdated {
  type: 'settings.updated'
  /** Keys that changed (e.g. ['accent_color']). Listeners decide whether they care. */
  keys: ReadonlyArray<string>
}

export interface UserscriptUpdated {
  type: 'userscript.updated'
  /** ids that changed; empty array means "the whole list" (full refresh). */
  ids: ReadonlyArray<string>
}

export interface PageIndexed {
  type: 'page.indexed'
  pageId: string
  at: number
}

export interface SemanticsStatusEvent {
  type: 'semantics.status'
  enabled: boolean
  modelReady: boolean
  indexed: number
  total: number
  queueDepth: number
  at: number
}

export interface SyncStarted {
  type: 'sync.started'
  peer: string
  at: number
}

export interface SyncCompleted {
  type: 'sync.completed'
  peer: string
  /** Number of change rows merged in from the peer. */
  applied: number
  at: number
}

export interface SyncError {
  type: 'sync.error'
  peer: string
  message: string
  at: number
}

export interface AudioChanged {
  type: 'audio.changed'
  pageId: string
  audible: boolean
  at: number
}

export type CoolEvent =
  | VisitOpened
  | VisitClosed
  | VisitFocused
  | VisitQueued
  | VisitPromoted
  | VisitDequeued
  | NavigationEvent
  | PageUpdated
  | SettingsUpdated
  | UserscriptUpdated
  | PageIndexed
  | SemanticsStatusEvent
  | SyncStarted
  | SyncCompleted
  | SyncError
  | AudioChanged

export class EventBus {
  private emitter = new EventEmitter()

  constructor() {
    this.emitter.setMaxListeners(64)
  }

  emit(event: CoolEvent): void {
    this.emitter.emit('event', event)
    this.emitter.emit(event.type, event)
  }

  on(handler: (event: CoolEvent) => void): () => void {
    this.emitter.on('event', handler)
    return () => this.emitter.off('event', handler)
  }

  onType<T extends CoolEvent['type']>(
    type: T,
    handler: (event: Extract<CoolEvent, { type: T }>) => void,
  ): () => void {
    const wrapped = handler as (event: CoolEvent) => void
    this.emitter.on(type, wrapped)
    return () => this.emitter.off(type, wrapped)
  }
}
