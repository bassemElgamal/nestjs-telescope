import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Redactor, type RedactOptions } from './redact';

export const ENTRY_TYPES = [
  'request',
  'job',
  'exception',
  'log',
  'query',
  'mail',
  'sms',
  'notification',
  'http',
] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

/** The columns the list filters and sorts on, besides type and summary. */
export interface EntryMeta {
  status?: number | null;
  durationMs?: number | null;
  queryCount?: number | null;
  method?: string | null;
  area?: string | null;
  platform?: string | null;
  actorType?: string | null;
  actorId?: string | null;
}

export type EntryInput = { [K in keyof EntryMeta]-?: EntryMeta[K] | null } & {
  batchId: string;
  type: EntryType;
  summary: string;
  content: unknown;
  createdAt: Date;
};

export type EntryWriter = (entries: EntryInput[]) => Promise<unknown>;

/** The entries one request, or one job run, records: written when it ends. */
export interface Batch {
  id: string;
  entries: EntryInput[];
  closed: boolean;
  /** Every query it ran, kept or not, and their total time. */
  queries: number;
  queryMs: number;
  /** Nothing run inside a muted batch is recorded. */
  muted?: boolean;
}

/** The entry a batch is about: the request, or the job run. */
export interface BatchHead {
  type: 'request' | 'job';
  summary: string;
  content: Record<string, unknown>;
  startedAt: Date;
  meta?: EntryMeta;
}

export interface RecorderOptions extends RedactOptions {
  enabled: boolean;
  writer?: EntryWriter;
  slowQueryMs?: number;
}

export interface MailRecord {
  to: string | string[];
  subject: string;
  from?: string | null;
  html?: string | null;
  text?: string | null;
  /** Which transport sent it, such as "smtp" or "ses". */
  sender?: string | null;
  /** Why it failed, when it did. */
  error?: unknown;
}

export interface SmsRecord {
  to: string;
  text: string;
  sender?: string | null;
  error?: unknown;
}

export interface NotificationRecord {
  /** Who it is for, such as `user #12`. */
  to: string;
  type: string;
  channel?: string | null;
  data?: unknown;
}

/** One request keeps at most this many entries; a runaway loop stays small. */
export const MAX_BATCH_ENTRIES = 500;
/** Entries recorded outside a request are written after this delay… */
export const FLUSH_DELAY_MS = 500;
/** …or as soon as this many are waiting. */
export const FLUSH_SIZE = 100;
/** Summaries fit an indexed text column on every database. */
export const SUMMARY_MAX = 191;
const REPORT_EVERY_MS = 60_000;

export const round = (ms: number) => Math.round(ms * 100) / 100;
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Telescope's recorder: watchers call `record()`, and each entry is linked to
 * the request (or job run) it happened in through an AsyncLocalStorage
 * batch. Recording never throws and never delays a response: entries are
 * written after the response is sent, and a failed write is reported on
 * stderr and dropped.
 */
export class Telescope {
  private readonly storage = new AsyncLocalStorage<Batch>();
  private enabled = false;
  private writer?: EntryWriter;
  private queue: EntryInput[] = [];
  private timer?: NodeJS.Timeout;
  private readonly pending = new Set<Promise<void>>();
  private lastReportAt = 0;
  /** Errors already recorded, so an error passed on twice is kept once. */
  private readonly recordedErrors = new WeakSet<object>();
  redactor = new Redactor();
  slowQueryMs = 100;

  configure(options: RecorderOptions): void {
    this.enabled = options.enabled;
    this.writer = options.writer;
    this.slowQueryMs = options.slowQueryMs ?? 100;
    this.redactor = new Redactor(options);
    if (!this.enabled) this.queue = [];
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  startBatch(): Batch {
    return {
      id: randomUUID(),
      entries: [],
      closed: false,
      queries: 0,
      queryMs: 0,
    };
  }

  run<T>(batch: Batch, fn: () => T): T {
    return this.storage.run(batch, fn);
  }

  /**
   * A batch that records nothing: for requests that are not recorded, so
   * their queries and logs aren't recorded on their own either.
   */
  mutedBatch(): Batch {
    return { ...this.startBatch(), muted: true };
  }

  /** Runs `fn` with nothing recorded, such as Telescope reading its own entries. */
  mute<T>(fn: () => T): T {
    return this.run(this.mutedBatch(), fn);
  }

  /**
   * Runs `fn` as part of `batch`, or outside every batch when there is
   * none: for watchers whose events arrive in another async context, such as
   * a response read on a pooled socket that an earlier request opened.
   */
  runIn<T>(batch: Batch | undefined, fn: () => T): T {
    return batch ? this.run(batch, fn) : this.storage.exit(fn);
  }

  /** The batch of the request or job running now, if any. */
  currentBatch(): Batch | undefined {
    return this.storage.getStore();
  }

  record(
    type: EntryType,
    summary: string,
    content: unknown,
    meta: EntryMeta = {},
  ): void {
    if (!this.enabled) return;
    try {
      const batch = this.storage.getStore();
      if (batch?.muted) return;
      const entry = this.entry(batch?.id ?? randomUUID(), type, summary, {
        content,
        meta,
      });
      if (batch && !batch.closed) {
        if (type === 'query') {
          batch.queries += 1;
          batch.queryMs += meta.durationMs ?? 0;
        }
        if (batch.entries.length < MAX_BATCH_ENTRIES) batch.entries.push(entry);
        return;
      }
      this.enqueue(entry);
    } catch (error) {
      this.report(error);
    }
  }

  /**
   * Records an error with its stack. The same error object is recorded once,
   * so the interceptor and your own exception filter can both pass it on.
   */
  recordException(exception: unknown): void {
    if (!this.enabled) return;
    if (typeof exception === 'object' && exception !== null) {
      if (this.recordedErrors.has(exception)) return;
      this.recordedErrors.add(exception);
    }
    const error =
      exception instanceof Error ? exception : new Error(String(exception));
    this.record('exception', `${error.name}: ${error.message}`, {
      class: error.constructor.name,
      message: error.message,
      location: locationOf(error.stack),
      stack: error.stack ?? null,
    });
  }

  recordMail(mail: MailRecord): void {
    const to = [mail.to].flat().join(', ');
    this.record('mail', `${to}: ${mail.subject}`, {
      to,
      from: mail.from ?? null,
      subject: mail.subject,
      text: mail.text ?? null,
      html: this.redactor.redactLimited(mail.html ?? null),
      sender: mail.sender ?? null,
      error:
        mail.error === undefined || mail.error === null
          ? null
          : messageOf(mail.error),
    });
  }

  recordSms(sms: SmsRecord): void {
    this.record('sms', `${sms.to}: ${sms.text}`, {
      to: sms.to,
      text: sms.text,
      sender: sms.sender ?? null,
      error:
        sms.error === undefined || sms.error === null
          ? null
          : messageOf(sms.error),
    });
  }

  recordNotification(notification: NotificationRecord): void {
    this.record('notification', `${notification.to}: ${notification.type}`, {
      to: notification.to,
      type: notification.type,
      channel: notification.channel ?? null,
      data: notification.data ?? null,
    });
  }

  /**
   * Runs a scheduled job as its own batch: its queries, logs and mail are
   * linked to one `job` entry that says how it went. A failure is recorded as
   * an exception too, and still thrown to the caller.
   */
  async recordJob<T>(name: string, job: () => Promise<T> | T): Promise<T> {
    if (!this.enabled) return job();
    const batch = this.startBatch();
    const startedAt = new Date();
    const started = performance.now();
    const close = (outcome: { result?: unknown; error?: unknown }) => {
      const durationMs = round(performance.now() - started);
      const failed = 'error' in outcome;
      const message = messageOf(outcome.error);
      this.closeBatch(batch, {
        type: 'job',
        summary: `${name}: ${failed ? `failed: ${message}` : 'done'}`,
        startedAt,
        content: {
          name,
          status: failed ? 'failed' : 'done',
          durationMs,
          result: failed ? null : (outcome.result ?? null),
          error: failed ? message : null,
        },
        meta: { durationMs },
      });
    };
    try {
      const result = await this.run(batch, job);
      close({ result });
      return result;
    } catch (error) {
      this.run(batch, () => this.recordException(error));
      close({ error });
      throw error;
    }
  }

  /**
   * Ends a batch: writes its head entry (the request or job run) first, with
   * how many queries ran and how long they took, then everything recorded
   * while it ran. Entries recorded after this, by work it left running, keep
   * its batch id and are written on their own.
   */
  closeBatch(batch: Batch, head: BatchHead): void {
    if (!this.enabled || batch.closed) return;
    batch.closed = true;
    try {
      const queryCount = batch.queries;
      const entry = this.entry(batch.id, head.type, head.summary, {
        content: { ...head.content, queryCount, queryMs: round(batch.queryMs) },
        meta: { ...head.meta, queryCount },
      });
      entry.createdAt = head.startedAt;
      this.write([entry, ...batch.entries]);
    } catch (error) {
      this.report(error);
    }
    batch.entries = [];
  }

  /** Writes everything waiting; resolves when every write has finished. */
  async drain(): Promise<void> {
    this.flushQueue();
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  private entry(
    batchId: string,
    type: EntryType,
    summary: string,
    { content, meta }: { content: unknown; meta: EntryMeta },
  ): EntryInput {
    const short = (value: string | null | undefined, max: number) =>
      value === null || value === undefined
        ? null
        : String(value).slice(0, max);
    return {
      batchId,
      type,
      summary: oneLine(summary).slice(0, SUMMARY_MAX),
      status: meta.status ?? null,
      durationMs: meta.durationMs ?? null,
      queryCount: meta.queryCount ?? null,
      method: short(meta.method, 10),
      area: short(meta.area, 50),
      platform: short(meta.platform, 50),
      actorType: short(meta.actorType, 50),
      actorId: short(meta.actorId, 100),
      content: this.redactor.redact(content),
      createdAt: new Date(),
    };
  }

  private enqueue(entry: EntryInput): void {
    this.queue.push(entry);
    if (this.queue.length >= FLUSH_SIZE) return this.flushQueue();
    if (!this.timer) {
      this.timer = setTimeout(() => this.flushQueue(), FLUSH_DELAY_MS);
      this.timer.unref();
    }
  }

  private flushQueue(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const entries = this.queue;
    this.queue = [];
    this.write(entries);
  }

  private write(entries: EntryInput[]): void {
    const writer = this.writer;
    if (!entries.length || !writer) return;
    const done: Promise<void> = Promise.resolve()
      // Muted, so a storage that calls the network or the database is not
      // recorded writing entries, which would never end.
      .then(() => this.mute(() => writer(entries)))
      .then(
        () => undefined,
        (error: unknown) => this.report(error),
      )
      .finally(() => this.pending.delete(done));
    this.pending.add(done);
  }

  /** For watchers: a failure to record is reported, never thrown. */
  reportError(error: unknown): void {
    this.report(error);
  }

  /** Reports a recording failure on stderr, at most once a minute. */
  private report(error: unknown): void {
    const now = Date.now();
    if (now - this.lastReportAt < REPORT_EVERY_MS) return;
    this.lastReportAt = now;
    process.stderr.write(`[Telescope] could not record: ${messageOf(error)}\n`);
  }
}

/** The first stack frame that is the app's own code, not node_modules. */
export function locationOf(stack: string | undefined): string | null {
  const frames = (stack ?? '')
    .split('\n')
    .slice(1)
    .map((line) => line.trim().replace(/^at\s+/, ''));
  const own = frames.find(
    (frame) => !frame.includes('node_modules') && !frame.startsWith('node:'),
  );
  return own ?? frames[0] ?? null;
}

/** The app's recorder; record mail, SMS, jobs and more through it. */
export const telescope = new Telescope();
