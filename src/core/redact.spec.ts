import { Prisma } from '../../test/generated/client';
import { HIDDEN, MAX_JSON_BYTES, MAX_STRING, Redactor } from './redact';

const redactor = new Redactor();
const redact = (value: unknown) => redactor.redact(value);
const redactHeaders = (headers: Record<string, unknown>) =>
  redactor.redactHeaders(headers);
const redactLimited = (value: unknown) => redactor.redactLimited(value);
const isHiddenKey = (key: string) => redactor.isHiddenKey(key);

describe('redact', () => {
  it('hides passwords, OTP codes and tokens at any depth and in any case', () => {
    expect(
      redact({
        email: 'a@b.com',
        password: 'Secret123',
        password_confirmation: 'Secret123',
        currentPassword: 'Old12345',
        code: '123456',
        data: { token: '1.abc', admin: { id: 1 } },
        items: [{ resetToken: 'r', pushToken: 'p', name: 'x' }],
      }),
    ).toEqual({
      email: 'a@b.com',
      password: HIDDEN,
      password_confirmation: HIDDEN,
      currentPassword: HIDDEN,
      code: HIDDEN,
      data: { token: HIDDEN, admin: { id: 1 } },
      items: [{ resetToken: HIDDEN, pushToken: HIDDEN, name: 'x' }],
    });
  });

  it('shows a secret that is empty as empty', () => {
    expect(redact({ password: null, token: undefined })).toEqual({
      password: null,
      token: null,
    });
  });

  it('knows the secret keys however they are written', () => {
    expect(isHiddenKey('Password-Confirmation')).toBe(true);
    expect(isHiddenKey('passwordHash')).toBe(true);
    expect(isHiddenKey('countryCode')).toBe(false);
    expect(isHiddenKey('device_type')).toBe(false);
  });

  it('makes values JSON can hold', () => {
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    expect(
      redact({
        when: new Date('2026-12-15T10:00:00Z'),
        big: BigInt(12),
        price: new Prisma.Decimal('149.50'),
        file: Buffer.from('abc'),
        fn: () => 1,
        symbol: Symbol('s'),
        circular,
      }),
    ).toEqual({
      when: '2026-12-15T10:00:00.000Z',
      big: '12',
      price: '149.5',
      file: '[3 bytes]',
      fn: '[function]',
      symbol: 'Symbol(s)',
      circular: { name: 'loop', self: '[circular]' },
    });
  });

  it('keeps plain values as they are', () => {
    expect(redact('text')).toBe('text');
    expect(redact(3)).toBe(3);
    expect(redact(false)).toBe(false);
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeNull();
  });

  it('cuts long strings and deep nesting', () => {
    const long = redact('x'.repeat(MAX_STRING + 5)) as string;
    expect(long.endsWith('… [5 more characters]')).toBe(true);
    let deep: Record<string, unknown> = { end: true };
    for (let i = 0; i < 20; i++) deep = { next: deep };
    expect(JSON.stringify(redact(deep))).toContain('[too deep]');
  });
});

describe('redactHeaders', () => {
  it('hides credentials and cookies, whatever their case', () => {
    expect(
      redactHeaders({
        Authorization: 'Bearer 1.abc',
        cookie: 'a=b',
        'set-cookie': ['a=b'],
        'x-api-key': 'k',
        'accept-language': 'ar',
      }),
    ).toEqual({
      Authorization: HIDDEN,
      cookie: HIDDEN,
      'set-cookie': HIDDEN,
      'x-api-key': HIDDEN,
      'accept-language': 'ar',
    });
  });
});

describe('redactHeaders, for API keys', () => {
  it('hides the API-key headers services use, and any header named like a secret', () => {
    expect(
      redactHeaders({
        'x-goog-api-key': 'k',
        'Ocp-Apim-Subscription-Key': 'k',
        'x-access-token': 't',
        'api-key': 'k',
        token: 't',
        'content-type': 'application/json',
      }),
    ).toEqual({
      'x-goog-api-key': HIDDEN,
      'Ocp-Apim-Subscription-Key': HIDDEN,
      'x-access-token': HIDDEN,
      'api-key': HIDDEN,
      token: HIDDEN,
      'content-type': 'application/json',
    });
  });
});

describe('redactLimited', () => {
  it('keeps a value that fits', () => {
    expect(redactLimited({ a: 1, password: 'x' })).toEqual({
      a: 1,
      password: HIDDEN,
    });
  });

  it('replaces a value too large to keep with its size', () => {
    const rows = Array.from({ length: 2000 }, (_, id) => ({
      id,
      name: 'x'.repeat(50),
    }));
    const result = redactLimited(rows);
    expect(result).toMatch(/^\[\d+ KB, too large to record\]$/);
    expect(JSON.stringify(rows).length).toBeGreaterThan(MAX_JSON_BYTES);
  });

  it('keeps nothing as null', () => {
    expect(redactLimited(undefined)).toBeNull();
  });
});

describe('Redactor options', () => {
  it('hides the keys and headers a project adds', () => {
    const custom = new Redactor({
      hiddenKeys: ['national_id'],
      hiddenHeaders: ['X-Signature'],
    });
    expect(custom.redact({ nationalId: '2990', name: 'Ali' })).toEqual({
      nationalId: HIDDEN,
      name: 'Ali',
    });
    expect(custom.redactHeaders({ 'x-signature': 'abc' })).toEqual({
      'x-signature': HIDDEN,
    });
    expect(custom.isHiddenKey('password')).toBe(true);
  });
});
