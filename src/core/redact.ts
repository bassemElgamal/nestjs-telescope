export const HIDDEN = '********';

/**
 * Request and response headers that are never stored, besides any header
 * named like a hidden key (such as `api-key` or `token`).
 */
export const DEFAULT_HIDDEN_HEADERS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-goog-api-key',
  'x-amz-security-token',
  'ocp-apim-subscription-key',
];

/**
 * Body, response and query-argument keys that are never stored. They are
 * compared without case, `_` or `-`: `password_confirmation`,
 * `passwordConfirmation` and `Password-Confirmation` are the same key.
 */
export const DEFAULT_HIDDEN_KEYS = [
  'password',
  'passwordConfirmation',
  'currentPassword',
  'newPassword',
  'oldPassword',
  'passwordHash',
  'otp',
  'code',
  'codeHash',
  'pin',
  'token',
  'tokenHash',
  'accessToken',
  'refreshToken',
  'idToken',
  'resetToken',
  'pushToken',
  'apiKey',
  'secret',
  'clientSecret',
  'privateKey',
  'cardNumber',
  'cvv',
  'cvc',
];

/** A string longer than this is cut. */
export const MAX_STRING = 10_000;
/** A value whose JSON is larger than this is replaced by a note. */
export const MAX_JSON_BYTES = 64 * 1024;
const MAX_DEPTH = 12;

export interface RedactOptions {
  /** Keys added to the default list. */
  hiddenKeys?: string[];
  /** Headers added to the default list. */
  hiddenHeaders?: string[];
}

const normalize = (key: string) => key.replace(/[-_]/g, '').toLowerCase();

/** decimal.js values (Prisma's Decimal) without importing Prisma. */
const isDecimal = (value: object): value is { toFixed(): string } =>
  'd' in value &&
  'e' in value &&
  's' in value &&
  typeof (value as { toFixed?: unknown }).toFixed === 'function' &&
  typeof (value as { isFinite?: unknown }).isFinite === 'function';

const cut = (text: string) =>
  text.length > MAX_STRING
    ? `${text.slice(0, MAX_STRING)}… [${text.length - MAX_STRING} more characters]`
    : text;

/**
 * Makes recorded values safe to store and show: secret keys and headers are
 * hidden, long strings are cut, and cycles, functions, bigints, buffers,
 * dates and decimals become printable.
 */
export class Redactor {
  private readonly keys: Set<string>;
  private readonly headers: Set<string>;

  constructor(options: RedactOptions = {}) {
    this.keys = new Set(
      [...DEFAULT_HIDDEN_KEYS, ...(options.hiddenKeys ?? [])].map(normalize),
    );
    this.headers = new Set(
      [...DEFAULT_HIDDEN_HEADERS, ...(options.hiddenHeaders ?? [])].map((h) =>
        h.toLowerCase(),
      ),
    );
  }

  isHiddenKey(key: string): boolean {
    return this.keys.has(normalize(key));
  }

  redactHeaders(headers: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [
        key,
        this.headers.has(key.toLowerCase()) || this.isHiddenKey(key)
          ? HIDDEN
          : value,
      ]),
    );
  }

  /** A JSON-safe copy of `value` with secrets hidden. */
  redact(value: unknown): unknown {
    return this.clean(value, 0, new WeakSet());
  }

  /**
   * `redact(value)`, or a short note when its JSON is too large to keep, so
   * one big upload or export cannot fill the storage.
   */
  redactLimited(value: unknown): unknown {
    const cleaned = this.redact(value);
    const size = Buffer.byteLength(JSON.stringify(cleaned) ?? '');
    return size > MAX_JSON_BYTES
      ? `[${Math.round(size / 1024)} KB, too large to record]`
      : cleaned;
  }

  private clean(value: unknown, depth: number, seen: WeakSet<object>): unknown {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return cut(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'function') return '[function]';
    if (typeof value === 'symbol') return value.toString();
    if (value instanceof Date) return value.toISOString();
    if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
    if (seen.has(value)) return '[circular]';
    if (depth >= MAX_DEPTH) return '[too deep]';
    seen.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => this.clean(item, depth + 1, seen));
    }
    if (isDecimal(value)) return value.toFixed();
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        this.isHiddenKey(key) && item !== null && item !== undefined
          ? HIDDEN
          : this.clean(item, depth + 1, seen),
      ]),
    );
  }
}
