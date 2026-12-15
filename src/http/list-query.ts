import { ENTRY_TYPES, type EntryType } from '../core/telescope';
import { SORTS, type ListQuery, type Sort } from '../storage/storage';

export const DEFAULT_TAKE = 50;
export const METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
];
const STATUS = /^(failed|[1-5]xx|[1-5]\d\d)$/;
const ACTOR = /^([\w.-]{1,50}):(.{1,100})$/;
const BATCH = /^[0-9a-f-]{36}$/i;

export type Errors = Record<string, string[]>;

const one = (value: unknown): string | undefined => {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first !== '' ? first : undefined;
};

/** Reads and checks the list filters; `errors` says what was wrong. */
export function parseListQuery(raw: Record<string, unknown>): {
  query?: ListQuery;
  errors?: Errors;
} {
  const errors: Errors = {};
  const fail = (field: string, message: string) => (errors[field] = [message]);
  const int = (field: string, min: number, max: number) => {
    const text = one(raw[field]);
    if (text === undefined) return undefined;
    const value = Number(text);
    if (!/^\d+$/.test(text) || value < min || value > max) {
      fail(field, `Must be a whole number from ${min} to ${max}.`);
      return undefined;
    }
    return value;
  };
  const text = (field: string, max: number) => {
    const value = one(raw[field]);
    if (value !== undefined && value.length > max) {
      fail(field, `Must be at most ${max} characters.`);
      return undefined;
    }
    return value;
  };

  const type = one(raw.type);
  if (type !== undefined && !ENTRY_TYPES.includes(type as EntryType)) {
    fail('type', `Must be one of: ${ENTRY_TYPES.join(', ')}.`);
  }
  const status = one(raw.status);
  if (status !== undefined && !STATUS.test(status)) {
    fail(
      'status',
      'Must be failed, a class such as 4xx, or a code such as 422.',
    );
  }
  const method = one(raw.method)?.toUpperCase();
  if (method !== undefined && !METHODS.includes(method)) {
    fail('method', `Must be one of: ${METHODS.join(', ')}.`);
  }
  const sort = one(raw.sort) ?? 'newest';
  if (!SORTS.includes(sort as Sort))
    fail('sort', `Must be one of: ${SORTS.join(', ')}.`);
  const actor = one(raw.actor);
  const actorMatch = actor === undefined ? null : ACTOR.exec(actor);
  if (actor !== undefined && !actorMatch)
    fail('actor', 'Must be type:id, such as user:12.');
  const batch = one(raw.batch);
  if (batch !== undefined && !BATCH.test(batch))
    fail('batch', 'Must be a batch id.');

  const query: ListQuery = {
    type: type as EntryType | undefined,
    search: text('search', 191),
    status,
    method,
    area: text('area', 50),
    platform: text('platform', 50),
    actorType: actorMatch?.[1],
    actorId: actorMatch?.[2],
    minDuration: int('minDuration', 0, 3_600_000),
    minQueries: int('minQueries', 0, 1_000_000),
    batchId: batch,
    sort: sort as Sort,
    page: int('page', 1, 100_000) ?? 1,
    take: int('take', 1, 100) ?? DEFAULT_TAKE,
  };
  return Object.keys(errors).length ? { errors } : { query };
}
