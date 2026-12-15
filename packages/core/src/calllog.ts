import type { CallRef, Source } from "./figure";

/** One upstream request (or cache hit). Never holds a key: keys travel in headers only. */
export interface CallLogEntry {
  id: string;
  source: Source;
  endpoint: string;
  params: Record<string, string>;
  requestedAt: string;
  respondedAt?: string;
  status?: number;
  durationMs?: number;
  cacheHit: boolean;
  /** For a cache hit: the call whose response was reused. */
  reusedCallId?: string;
  error?: string;
}

/** Parameter names that could carry a secret. `publicKey`-style names are allowed. */
const SECRET_PARAM =
  /^(key|token)$|api[_-]?key|access[_-]?token|secret|password|private|seed|auth/i;

/**
 * Append-only log of upstream calls for one request scope. Serialise it with the API response so
 * every figure can be traced to an endpoint and a time.
 *
 * Call ids are unique across logs (`<uuid>-c<n>`), so a figure derived from calls recorded in two
 * different logs keeps every source instead of collapsing ids that happen to match.
 */
export class CallLog {
  readonly entries: CallLogEntry[] = [];
  /** Random per-log UUID that makes call ids unique across logs and processes. */
  readonly scope: string = globalThis.crypto.randomUUID();
  #next = 1;

  add(entry: Omit<CallLogEntry, "id">): CallLogEntry {
    for (const name of Object.keys(entry.params)) {
      if (SECRET_PARAM.test(name)) {
        throw new Error(`Refusing to log parameter "${name}": secrets never enter the call log.`);
      }
    }
    const full: CallLogEntry = { id: `${this.scope}-c${this.#next++}`, ...entry };
    this.entries.push(full);
    return full;
  }

  /**
   * Record a call made in another log (a shared-cache hit) under its original id and timestamps,
   * so ids this log's cache hits point at resolve here. No-op if this log already has it.
   */
  adopt(entry: CallLogEntry): void {
    if (this.entries.some((e) => e.id === entry.id)) return;
    this.entries.push({ ...entry, params: { ...entry.params } });
  }

  static ref(entry: CallLogEntry): CallRef {
    return {
      callId: entry.reusedCallId ?? entry.id,
      source: entry.source,
      endpoint: entry.endpoint,
      asOf: entry.respondedAt ?? entry.requestedAt,
    };
  }

  toJSON(): CallLogEntry[] {
    return this.entries;
  }
}
