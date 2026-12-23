import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { telescope } from './core/telescope';
import { TELESCOPE_OPTIONS, type ResolvedOptions } from './options';
import { watchHttpClient } from './watchers/http-client.watcher';
import type { ListQuery, StoredEntry } from './storage/storage';

const HOUR_MS = 3_600_000;
/** Exception groups the page lists, most recent first. */
export const EXCEPTION_GROUPS = 100;
/** The most entries of one batch shown with an entry. */
export const BATCH_LIMIT = 500;

/** The fields of each entry type that the list shows. */
const PREVIEW_FIELDS: Record<string, string[]> = {
  request: [
    'method',
    'uri',
    'route',
    'status',
    'durationMs',
    'actor',
    'client',
  ],
  job: ['name', 'status', 'durationMs', 'error'],
  exception: ['class', 'message', 'location'],
  query: ['model', 'operation', 'durationMs', 'slow', 'error', 'fingerprint'],
  mail: ['to', 'subject', 'error'],
  sms: ['to', 'error'],
  notification: ['to', 'type', 'channel'],
  http: ['method', 'url', 'host', 'status', 'durationMs', 'error'],
  log: ['level', 'context'],
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** An entry as the list shows it: its columns and a few content fields. */
export function presentEntry(row: StoredEntry) {
  const content = asRecord(row.content);
  return {
    id: row.id,
    batchId: row.batchId,
    type: row.type,
    summary: row.summary,
    status: row.status,
    durationMs: row.durationMs,
    queryCount: row.queryCount,
    method: row.method,
    area: row.area,
    platform: row.platform,
    actor: row.actorType ? { type: row.actorType, id: row.actorId } : null,
    preview: Object.fromEntries(
      (PREVIEW_FIELDS[row.type] ?? []).map((key) => [
        key,
        content[key] ?? null,
      ]),
    ),
    createdAt: new Date(row.createdAt),
  };
}

const portOf = (address: unknown): number | null =>
  address && typeof address === 'object' && 'port' in address
    ? Number(address.port)
    : null;

@Injectable()
export class TelescopeService implements OnModuleInit, OnModuleDestroy {
  private pruneTimer?: NodeJS.Timeout;
  private stopHttpClient?: () => void;
  private server?: { address(): unknown };

  constructor(@Inject(TELESCOPE_OPTIONS) readonly options: ResolvedOptions) {}

  get enabled(): boolean {
    return this.options.enabled;
  }

  private get storage() {
    return this.options.storage;
  }

  onModuleInit(): void {
    telescope.configure({
      enabled: this.enabled,
      slowQueryMs: this.options.slowQueryMs,
      hiddenKeys: this.options.raw.hiddenKeys,
      hiddenHeaders: this.options.raw.hiddenHeaders,
      writer: (entries) => this.storage.write(entries),
    });
    if (!this.enabled) return;
    if (this.options.recordHttpClient)
      this.stopHttpClient = watchHttpClient(telescope, {
        ignoreHosts: this.options.raw.ignoreHosts,
        ownPort: () => portOf(this.server?.address()),
      });
    const prune = () =>
      void telescope
        .recordJob('telescope:prune', () => this.prune())
        .catch(() => undefined);
    prune();
    this.pruneTimer = setInterval(prune, HOUR_MS);
    this.pruneTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.pruneTimer);
    this.stopHttpClient?.();
    this.stopHttpClient = undefined;
    await telescope.drain();
  }

  /** The app's own HTTP server: calls to it are requests, not calls out. */
  useServer(server: { address(): unknown }): void {
    this.server = server;
  }

  /** Deletes entries older than `pruneHours`. */
  prune(now = new Date()): Promise<number> {
    return this.storage.prune(
      new Date(now.getTime() - this.options.pruneHours * HOUR_MS),
    );
  }

  /** What the page needs before anyone signs in; nothing secret. */
  settings() {
    const { appName, backLink } = this.options.raw;
    return {
      appName: appName ?? null,
      backLink: backLink?.url
        ? { url: backLink.url, label: backLink.label ?? 'Back' }
        : null,
      pruneHours: this.options.pruneHours,
      slowQueryMs: this.options.slowQueryMs,
      auth: {
        basic: this.options.basicAuth !== null,
        token: this.options.raw.authorize !== undefined,
        localOnly:
          this.options.basicAuth === null && !this.options.raw.authorize,
      },
    };
  }

  async list(query: ListQuery) {
    const { rows, total } = await this.storage.list(query);
    return {
      entries: rows.map(presentEntry),
      page: query.page,
      take: query.take,
      total,
      hasMore: query.page * query.take < total,
    };
  }

  /** One entry with everything else its request or job run recorded. */
  async find(id: number) {
    const row = await this.storage.find(id);
    if (!row) return null;
    const batch = await this.storage.batch(row.batchId, row.id, BATCH_LIMIT);
    return {
      entry: { ...presentEntry(row), content: row.content },
      batch: batch.map(presentEntry),
    };
  }

  counts() {
    return this.storage.counts();
  }

  facets() {
    return this.storage.facets();
  }

  exceptionGroups() {
    return this.storage.exceptionGroups(EXCEPTION_GROUPS);
  }

  clear() {
    return this.storage.clear();
  }
}
