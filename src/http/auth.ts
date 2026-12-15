import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { ResolvedOptions } from '../options';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip'];

const sha256 = (text: string) => createHash('sha256').update(text).digest();
const same = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

/** The username and password of a `Basic` Authorization header. */
export function basicCredentials(
  req: Request,
): { username: string; password: string } | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(
    req.headers.authorization ?? '',
  );
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  return {
    username: decoded.slice(0, colon),
    password: decoded.slice(colon + 1),
  };
}

export function basicAuthPasses(
  req: Request,
  options: ResolvedOptions,
): boolean {
  const expected = options.basicAuth;
  const given = basicCredentials(req);
  if (!expected || !given) return false;
  // Both compared, so the time taken says nothing about which one was wrong.
  const user = same(given.username, expected.username);
  const password = same(given.password, expected.password);
  return user && password;
}

/**
 * A request made on this machine and not passed on by a proxy: a proxy on
 * the same server would otherwise make every visitor look local.
 */
export function isLocalRequest(req: Request): boolean {
  if (PROXY_HEADERS.some((name) => req.headers[name] !== undefined))
    return false;
  return LOOPBACK.has(req.socket?.remoteAddress ?? '');
}

/**
 * Whether the request may read Telescope: your `authorize` check or the
 * basic-auth password, either one; with neither set up, only local requests.
 */
export async function isAllowed(
  req: Request,
  options: ResolvedOptions,
): Promise<boolean> {
  const authorize = options.raw.authorize;
  if (!authorize && !options.basicAuth) return isLocalRequest(req);
  if (basicAuthPasses(req, options)) return true;
  if (!authorize) return false;
  try {
    return (await authorize(req)) === true;
  } catch {
    return false;
  }
}
