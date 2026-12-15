import type { Request } from 'express';
import { resolveOptions } from '../resolve-options';
import type { TelescopeOptions } from '../options';
import {
  basicAuthPasses,
  basicCredentials,
  isAllowed,
  isLocalRequest,
} from './auth';

const req = (
  headers: Record<string, string> = {},
  remoteAddress = '127.0.0.1',
) => ({ headers, socket: { remoteAddress } }) as unknown as Request;

const basic = (text: string) => `Basic ${Buffer.from(text).toString('base64')}`;

const options = (raw: TelescopeOptions) =>
  resolveOptions({ basicAuth: false, ...raw });

describe('auth', () => {
  it('reads basic credentials, with a colon in the password', () => {
    expect(basicCredentials(req({ authorization: basic('a:b:c') }))).toEqual({
      username: 'a',
      password: 'b:c',
    });
    expect(
      basicCredentials(req({ authorization: basic('nocolon') })),
    ).toBeNull();
    expect(basicCredentials(req({ authorization: 'Bearer x' }))).toBeNull();
    expect(basicCredentials(req())).toBeNull();
  });

  it('checks the basic password', () => {
    const set = options({ basicAuth: { username: 'dev', password: 'pw' } });
    expect(basicAuthPasses(req({ authorization: basic('dev:pw') }), set)).toBe(
      true,
    );
    expect(basicAuthPasses(req({ authorization: basic('dev:no') }), set)).toBe(
      false,
    );
    expect(basicAuthPasses(req({ authorization: basic('x:pw') }), set)).toBe(
      false,
    );
    expect(basicAuthPasses(req(), set)).toBe(false);
    expect(
      basicAuthPasses(req({ authorization: basic('dev:pw') }), options({})),
    ).toBe(false);
  });

  it('treats only loopback requests without proxy headers as local', () => {
    expect(isLocalRequest(req())).toBe(true);
    expect(isLocalRequest(req({}, '::1'))).toBe(true);
    expect(isLocalRequest(req({}, '::ffff:127.0.0.1'))).toBe(true);
    expect(isLocalRequest(req({}, '10.0.0.4'))).toBe(false);
    expect(isLocalRequest(req({ 'x-forwarded-for': '1.2.3.4' }))).toBe(false);
    expect(isLocalRequest(req({ forwarded: 'for=1.2.3.4' }))).toBe(false);
    expect(isLocalRequest(req({ 'x-real-ip': '1.2.3.4' }))).toBe(false);
    expect(isLocalRequest({ headers: {} } as unknown as Request)).toBe(false);
  });

  it('allows local requests only, when nothing else is set up', async () => {
    expect(await isAllowed(req(), options({}))).toBe(true);
    expect(await isAllowed(req({}, '10.0.0.4'), options({}))).toBe(false);
  });

  it('allows the basic password or the authorize check, either one', async () => {
    const set = options({
      basicAuth: { username: 'dev', password: 'pw' },
      authorize: (r) =>
        Promise.resolve(r.headers.authorization === 'Bearer ok'),
    });
    const remote = (authorization: string) =>
      req({ authorization }, '10.0.0.4');
    expect(await isAllowed(remote(basic('dev:pw')), set)).toBe(true);
    expect(await isAllowed(remote('Bearer ok'), set)).toBe(true);
    expect(await isAllowed(remote('Bearer no'), set)).toBe(false);
    // Set up auth means no free pass for local requests.
    expect(await isAllowed(req(), set)).toBe(false);

    const basicOnly = options({
      basicAuth: { username: 'dev', password: 'pw' },
    });
    expect(await isAllowed(remote('Bearer ok'), basicOnly)).toBe(false);
  });

  it('refuses when the authorize check throws or answers anything but true', async () => {
    const throws = options({
      authorize: () => {
        throw new Error('no session');
      },
    });
    expect(await isAllowed(req(), throws)).toBe(false);
    const truthy = options({
      authorize: () => 'yes' as unknown as boolean,
    });
    expect(await isAllowed(req(), truthy)).toBe(false);
  });
});
