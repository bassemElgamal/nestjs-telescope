import type { EntryInput } from '../core/telescope';
import {
  statusRange,
  type ExceptionGroup,
  type ListQuery,
  type StoredEntry,
  type TelescopeStorage,
} from './storage';

/**
 * Keeps the latest entries in memory: nothing to set up, gone on restart, and
 * per process. Good for trying Telescope and for local development.
 */
export class MemoryStorage implements TelescopeStorage {
  private rows: StoredEntry[] = [];
  private nextId = 1;

  constructor(private readonly maxEntries = 5000) {}

  write(entries: EntryInput[]): Promise<void> {
    for (const entry of entries)
      this.rows.push({ ...entry, id: this.nextId++ });
    if (this.rows.length > this.maxEntries) {
      this.rows = this.rows.slice(this.rows.length - this.maxEntries);
    }
    return Promise.resolve();
  }

  list(query: ListQuery): Promise<{ rows: StoredEntry[]; total: number }> {
    const matches = this.rows.filter((row) => matchesQuery(row, query));
    matches.sort(compare(query.sort));
    const start = (query.page - 1) * query.take;
    return Promise.resolve({
      rows: matches.slice(start, start + query.take),
      total: matches.length,
    });
  }

  find(id: number): Promise<StoredEntry | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }

  batch(
    batchId: string,
    exceptId: number,
    limit: number,
  ): Promise<StoredEntry[]> {
    return Promise.resolve(
      this.rows
        .filter((row) => row.batchId === batchId && row.id !== exceptId)
        .sort((a, b) => a.id - b.id)
        .slice(0, limit),
    );
  }

  counts(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const row of this.rows) counts[row.type] = (counts[row.type] ?? 0) + 1;
    return Promise.resolve(counts);
  }

  facets(): Promise<{ areas: string[]; platforms: string[] }> {
    const distinct = (pick: (row: StoredEntry) => string | null) =>
      [...new Set(this.rows.map(pick).filter((v): v is string => !!v))].sort();
    return Promise.resolve({
      areas: distinct((row) => row.area),
      platforms: distinct((row) => row.platform),
    });
  }

  exceptionGroups(limit: number): Promise<ExceptionGroup[]> {
    const groups = new Map<string, ExceptionGroup>();
    for (const row of this.rows) {
      if (row.type !== 'exception') continue;
      const group = groups.get(row.summary);
      if (!group) {
        groups.set(row.summary, {
          summary: row.summary,
          count: 1,
          firstSeen: row.createdAt,
          lastSeen: row.createdAt,
          lastId: row.id,
        });
        continue;
      }
      group.count += 1;
      if (row.createdAt < group.firstSeen) group.firstSeen = row.createdAt;
      if (row.createdAt > group.lastSeen) group.lastSeen = row.createdAt;
      if (row.id > group.lastId) group.lastId = row.id;
    }
    return Promise.resolve(
      [...groups.values()].sort((a, b) => b.lastId - a.lastId).slice(0, limit),
    );
  }

  prune(date: Date): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.createdAt >= date);
    return Promise.resolve(before - this.rows.length);
  }

  clear(): Promise<number> {
    const count = this.rows.length;
    this.rows = [];
    return Promise.resolve(count);
  }
}

function matchesQuery(row: StoredEntry, q: ListQuery): boolean {
  if (q.type && row.type !== q.type) return false;
  if (q.batchId && row.batchId !== q.batchId) return false;
  if (q.search && !row.summary.toLowerCase().includes(q.search.toLowerCase())) {
    return false;
  }
  if (q.status) {
    const { gte, lt } = statusRange(q.status);
    if (row.status === null || row.status < gte || row.status >= lt)
      return false;
  }
  if (q.method && row.method !== q.method) return false;
  if (q.area && row.area !== q.area) return false;
  if (q.platform && row.platform !== q.platform) return false;
  if (
    q.actorType &&
    (row.actorType !== q.actorType || row.actorId !== q.actorId)
  ) {
    return false;
  }
  if (q.minDuration !== undefined && (row.durationMs ?? -1) < q.minDuration) {
    return false;
  }
  if (q.minQueries !== undefined && (row.queryCount ?? -1) < q.minQueries) {
    return false;
  }
  return true;
}

function compare(sort: ListQuery['sort']) {
  const byNumber =
    (pick: (row: StoredEntry) => number | null) =>
    (a: StoredEntry, b: StoredEntry) =>
      (pick(b) ?? -Infinity) - (pick(a) ?? -Infinity) || b.id - a.id;
  switch (sort) {
    case 'oldest':
      return (a: StoredEntry, b: StoredEntry) => a.id - b.id;
    case 'slowest':
      return byNumber((row) => row.durationMs);
    case 'queries':
      return byNumber((row) => row.queryCount);
    default:
      return (a: StoredEntry, b: StoredEntry) => b.id - a.id;
  }
}
