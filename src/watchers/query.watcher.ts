import {
  round,
  telescope as defaultTelescope,
  type Telescope,
} from '../core/telescope';

/** Telescope's own writes are not recorded: that would never end. */
const OWN_MODEL = 'TelescopeEntry';
const FINGERPRINT_MAX = 500;

export interface Operation {
  model?: string;
  operation: string;
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
}

/**
 * A Prisma client extension that records every query: model, operation, the
 * arguments, how long it took and whether it failed. It runs in the caller's
 * async context, so each query is linked to the request that ran it.
 *
 * ```ts
 * const prisma = new PrismaClient().$extends(telescopeQueries());
 * ```
 */
export function telescopeQueries(telescope: Telescope = defaultTelescope) {
  return {
    name: 'telescope',
    query: {
      $allOperations: (operation: Operation) =>
        watchQuery(telescope, operation),
    },
  };
}

export async function watchQuery(
  telescope: Telescope,
  { model, operation, args, query }: Operation,
): Promise<unknown> {
  if (!telescope.isEnabled || model === OWN_MODEL) return query(args);
  const started = process.hrtime.bigint();
  const record = (error?: unknown) => {
    const durationMs = round(Number(process.hrtime.bigint() - started) / 1e6);
    const sql = rawSql(operation, args);
    const redactor = telescope.redactor;
    telescope.record(
      'query',
      sql ?? `${model ? `${model}.` : ''}${operation}`,
      {
        model: model ?? null,
        operation,
        fingerprint: fingerprint(model, operation, sql ?? args),
        sql: sql ?? null,
        bindings: sql ? redactor.redactLimited(rawBindings(args)) : null,
        args: sql ? null : redactor.redactLimited(args ?? null),
        durationMs,
        slow: durationMs >= telescope.slowQueryMs,
        error: error instanceof Error ? error.message : null,
      },
      { durationMs },
    );
  };
  try {
    const result = await query(args);
    record();
    return result;
  } catch (error) {
    record(error);
    throw error;
  }
}

/**
 * The query with its values left out: the same statement run again with other
 * values has the same fingerprint, which is how the page spots N+1 queries.
 */
export function fingerprint(
  model: string | undefined,
  operation: string,
  args: unknown,
): string {
  const text =
    typeof args === 'string' ? args : (JSON.stringify(shape(args, 0)) ?? '');
  return `${model ? `${model}.` : ''}${operation} ${text}`.slice(
    0,
    FINGERPRINT_MAX,
  );
}

function shape(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object') return '?';
  if (depth > 8) return '…';
  if (Array.isArray(value)) {
    const items = new Set(
      value.map((item) => JSON.stringify(shape(item, depth + 1))),
    );
    return [...items].map((item) => JSON.parse(item) as unknown);
  }
  if (value instanceof Date || Buffer.isBuffer(value) || 'toFixed' in value) {
    return '?';
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [
        key,
        shape((value as Record<string, unknown>)[key], depth + 1),
      ]),
  );
}

/** The SQL of `$queryRaw`, `$executeRaw` and their `Unsafe` forms. */
function rawSql(operation: string, args: unknown): string | null {
  if (!/^\$(query|execute)Raw/.test(operation)) return null;
  if (Array.isArray(args) && typeof args[0] === 'string') return args[0];
  const strings = (args as { strings?: unknown } | null)?.strings;
  if (Array.isArray(strings)) return strings.join('?');
  return null;
}

function rawBindings(args: unknown): unknown {
  if (Array.isArray(args)) return args.slice(1);
  return (args as { values?: unknown } | null)?.values ?? [];
}
