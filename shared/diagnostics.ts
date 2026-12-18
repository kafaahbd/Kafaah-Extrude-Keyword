import type { DetectionSource, MatchRule } from './types';

export type DiagnosticStage =
  | 'content_init'
  | 'initial_scan_start'
  | 'initial_scan_finish'
  | 'mutation_detected'
  | 'scan_scheduled'
  | 'scan_started'
  | 'match_found'
  | 'block_decision_completed'
  | 'bg_message_sent'
  | 'bg_response_received'
  | 'overlay_mounted'
  | 'visual_reminder_hydrated'
  | 'audio_status_settled'
  | 'lock_attempt_started'
  | 'lock_view_registered'
  | 'lock_heartbeat_received'
  | 'lock_blur_ignored_same_window'
  | 'lock_focus_verification_started'
  | 'lock_focus_restored'
  | 'lock_invalidated'
  | 'lock_completed';

export interface DiagnosticRecordInput {
  traceId?: string;
  source?: DetectionSource;
  matchRule?: MatchRule;
  action?: string;
  reason?: string;
  count?: number;
  durationMs?: number;
  ok?: boolean;
  messageType?: string;
}

export interface DiagnosticEvent {
  seq: number;
  timestamp: number;
  traceId: string;
  stage: DiagnosticStage;
  source?: DetectionSource;
  matchRule?: MatchRule;
  action?: string;
  reason?: string;
  count?: number;
  durationMs?: number;
  ok?: boolean;
  messageType?: string;
}

export interface DiagnosticSnapshot {
  schemaVersion: 1;
  enabled: boolean;
  capacity: number;
  totalRecorded: number;
  events: DiagnosticEvent[];
}

const DEFAULT_CAPACITY = 100;
const MAX_SAFE_TOKEN_LEN = 64;
const SAFE_TOKEN_RE = /^[a-z0-9_.:-]+$/i;

function nowTimestamp(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return Math.round(performance.now() * 100) / 100;
  }
  return Date.now();
}

function sanitizeToken(value: string | undefined): string | undefined {
  if (!value || typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SAFE_TOKEN_LEN || !SAFE_TOKEN_RE.test(trimmed)) {
    return 'redacted';
  }
  return trimmed;
}

/**
 * Lightweight, privacy-safe, opt-in diagnostic circular buffer.
 * Disabled by default: when disabled, performs zero allocations, zero timing calls,
 * and stores zero events.
 */
export class DiagnosticRecorder {
  private readonly capacity: number;
  private enabled = false;
  private events: DiagnosticEvent[] = [];
  private seq = 0;
  private traceCounter = 0;

  constructor(capacity = DEFAULT_CAPACITY) {
    this.capacity = Math.max(10, Math.min(500, capacity));
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.enabled === next) {
      return;
    }
    this.enabled = next;
    if (!next) {
      this.events = [];
      this.seq = 0;
    }
  }

  createTraceId(prefix = 'tr'): string {
    if (!this.enabled) {
      return '';
    }
    this.traceCounter += 1;
    const safePrefix = sanitizeToken(prefix) ?? 'tr';
    return `${safePrefix}_${this.traceCounter}`;
  }

  record(stage: DiagnosticStage, input?: DiagnosticRecordInput): void {
    if (!this.enabled) {
      return;
    }

    this.seq += 1;
    const event: DiagnosticEvent = {
      seq: this.seq,
      timestamp: nowTimestamp(),
      traceId: sanitizeToken(input?.traceId) ?? `ev_${this.seq}`,
      stage,
    };

    if (input?.source !== undefined) {
      event.source = input.source;
    }
    if (input?.matchRule !== undefined) {
      event.matchRule = input.matchRule;
    }
    if (input?.action !== undefined) {
      event.action = sanitizeToken(input.action);
    }
    if (input?.reason !== undefined) {
      event.reason = sanitizeToken(input.reason);
    }
    if (typeof input?.count === 'number' && Number.isFinite(input.count)) {
      event.count = Math.max(0, Math.round(input.count));
    }
    if (typeof input?.durationMs === 'number' && Number.isFinite(input.durationMs)) {
      event.durationMs = Math.max(0, Math.round(input.durationMs * 100) / 100);
    }
    if (typeof input?.ok === 'boolean') {
      event.ok = input.ok;
    }
    if (input?.messageType !== undefined) {
      event.messageType = sanitizeToken(input.messageType);
    }

    if (this.events.length >= this.capacity) {
      this.events.shift();
    }
    this.events.push(event);
  }

  getSnapshot(): DiagnosticSnapshot {
    if (!this.enabled) {
      return {
        schemaVersion: 1,
        enabled: false,
        capacity: this.capacity,
        totalRecorded: 0,
        events: [],
      };
    }

    return {
      schemaVersion: 1,
      enabled: true,
      capacity: this.capacity,
      totalRecorded: this.seq,
      events: this.events.map((item) => ({ ...item })),
    };
  }

  exportJson(): string {
    return JSON.stringify(
      {
        ...this.getSnapshot(),
        exportedAt: new Date().toISOString(),
      },
      null,
      2
    );
  }

  clear(): void {
    this.events = [];
    this.seq = 0;
  }
}
