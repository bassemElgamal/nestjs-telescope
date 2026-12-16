import type { EntryInput } from '../core/telescope';
import {
  statusRange,
  type ExceptionGroup,
  type ListQuery,
  type StoredEntry,
  type TelescopeStorage,
} from './storage';

// Loosely typed on purpose: the real types come from the project's own
// generated client, which this package cannot import.
/** The parts of `prisma.telescopeEntry` Telescope uses. */
export interface TelescopeEntryDelegate {
  createMany(args: any): Promise<unknown>;
  findMany(args: any): Promise<any[]>;
  findUnique(args: any): Promise<any>;
  count(args: any): Promise<number>;
  groupBy(args: any): Promise<any[]>;
  deleteMany(args: any): Promise<{ count: number }>;
}

/** A Prisma client whose schema has Telescope's `TelescopeEntry` model. */
export interface PrismaWithTelescope {
  telescopeEntry: TelescopeEntryDelegate;
}

type Where = Record<string, unknown>;

const ORDER: Record<ListQuery['sort'], object[]> = {
  newest: [{ id: 'desc' }],
  oldest: [{ id: 'asc' }],
  slowest: [{ durationMs: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
  queries: [{ queryCount: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
};

/**
 * Keeps entries in your database through Prisma. Add the `TelescopeEntry`
 * model from `node_modules/@basemmohamed97/nestjs-telescope/prisma/telescope.prisma` to your
 * schema and run a migration first.
 */
export class PrismaStorage implements TelescopeStorage {
  constructor(private readonly prisma: PrismaWithTelescope) {}

  private get entries(): TelescopeEntryDelegate {
    return this.prisma.telescopeEntry;
  }

  async write(entries: EntryInput[]): Promise<void> {
    await this.entries.createMany({ data: entries });
  }

  async list(
    query: ListQuery,
  ): Promise<{ rows: StoredEntry[]; total: number }> {
    const where = whereOf(query);
    const [rows, total] = await Promise.all([
      this.entries.findMany({
        where,
        orderBy: ORDER[query.sort],
        skip: (query.page - 1) * query.take,
        take: query.take,
      }),
      this.entries.count({ where }),
    ]);
    return { rows: rows as StoredEntry[], total };
  }

  async find(id: number): Promise<StoredEntry | null> {
    return ((await this.entries.findUnique({ where: { id } })) ??
      null) as StoredEntry | null;
  }

  async batch(
    batchId: string,
    exceptId: number,
    limit: number,
  ): Promise<StoredEntry[]> {
    return (await this.entries.findMany({
      where: { batchId, id: { not: exceptId } },
      orderBy: { id: 'asc' },
      take: limit,
    })) as StoredEntry[];
  }

  async counts(): Promise<Record<string, number>> {
    const groups = (await this.entries.groupBy({
      by: ['type'],
      _count: { _all: true },
    })) as { type: string; _count: { _all: number } }[];
    return Object.fromEntries(groups.map((g) => [g.type, g._count._all]));
  }

  async facets(): Promise<{ areas: string[]; platforms: string[] }> {
    const distinct = async (field: 'area' | 'platform') => {
      const groups = (await this.entries.groupBy({
        by: [field],
        where: { [field]: { not: null } },
        orderBy: { [field]: 'asc' },
        take: 50,
      })) as Record<string, string>[];
      return groups.map((g) => g[field]);
    };
    const [areas, platforms] = await Promise.all([
      distinct('area'),
      distinct('platform'),
    ]);
    return { areas, platforms };
  }

  async exceptionGroups(limit: number): Promise<ExceptionGroup[]> {
    const groups = (await this.entries.groupBy({
      by: ['summary'],
      where: { type: 'exception' },
      _count: { _all: true },
      _min: { createdAt: true },
      _max: { id: true, createdAt: true },
      orderBy: { _max: { id: 'desc' } },
      take: limit,
    })) as {
      summary: string;
      _count: { _all: number };
      _min: { createdAt: Date };
      _max: { id: number; createdAt: Date };
    }[];
    return groups.map((g) => ({
      summary: g.summary,
      count: g._count._all,
      firstSeen: g._min.createdAt,
      lastSeen: g._max.createdAt,
      lastId: g._max.id,
    }));
  }

  async prune(date: Date): Promise<number> {
    const { count } = await this.entries.deleteMany({
      where: { createdAt: { lt: date } },
    });
    return count;
  }

  async clear(): Promise<number> {
    const { count } = await this.entries.deleteMany({});
    return count;
  }
}

function whereOf(q: ListQuery): Where {
  return {
    ...(q.type && { type: q.type }),
    ...(q.batchId && { batchId: q.batchId }),
    ...(q.search && { summary: { contains: q.search } }),
    ...(q.status && { status: statusRange(q.status) }),
    ...(q.method && { method: q.method }),
    ...(q.area && { area: q.area }),
    ...(q.platform && { platform: q.platform }),
    ...(q.actorType && { actorType: q.actorType, actorId: q.actorId }),
    ...(q.minDuration !== undefined && { durationMs: { gte: q.minDuration } }),
    ...(q.minQueries !== undefined && { queryCount: { gte: q.minQueries } }),
  };
}
