import type { EntryInput, EntryType } from '../core/telescope';

export type StoredEntry = EntryInput & { id: number };

export const SORTS = ['newest', 'oldest', 'slowest', 'queries'] as const;
export type Sort = (typeof SORTS)[number];

/** A list request, already checked. */
export interface ListQuery {
  type?: EntryType;
  search?: string;
  /** `failed`, a class such as `4xx`, or a code such as `422`. */
  status?: string;
  method?: string;
  area?: string;
  platform?: string;
  actorType?: string;
  actorId?: string;
  minDuration?: number;
  minQueries?: number;
  batchId?: string;
  sort: Sort;
  page: number;
  take: number;
}

export interface ExceptionGroup {
  summary: string;
  count: number;
  firstSeen: Date;
  lastSeen: Date;
  lastId: number;
}

/** Where entries are kept. Implement it to use another database. */
export interface TelescopeStorage {
  write(entries: EntryInput[]): Promise<void>;
  list(query: ListQuery): Promise<{ rows: StoredEntry[]; total: number }>;
  find(id: number): Promise<StoredEntry | null>;
  /** The other entries of a batch, oldest first. */
  batch(
    batchId: string,
    exceptId: number,
    limit: number,
  ): Promise<StoredEntry[]>;
  counts(): Promise<Record<string, number>>;
  /** The areas and platforms recorded, for the filters. */
  facets(): Promise<{ areas: string[]; platforms: string[] }>;
  /** Exceptions grouped by summary, the most recent first. */
  exceptionGroups(limit: number): Promise<ExceptionGroup[]>;
  /** Deletes entries created before `date`; returns how many. */
  prune(date: Date): Promise<number>;
  clear(): Promise<number>;
}

/** The range a status filter means. */
export function statusRange(status: string): { gte: number; lt: number } {
  if (status === 'failed') return { gte: 400, lt: 600 };
  const hundreds = Number(status[0]) * 100;
  if (status.endsWith('xx')) return { gte: hundreds, lt: hundreds + 100 };
  return { gte: Number(status), lt: Number(status) + 1 };
}
