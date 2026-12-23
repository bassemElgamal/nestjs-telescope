import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import {
  round,
  telescope as defaultTelescope,
  type Batch,
  type Telescope,
} from '../core/telescope';
import { HIDDEN, type Redactor } from '../core/redact';

export interface HttpClientWatchOptions {
  /**
   * Hosts whose calls are not recorded. A string matches the host name, or
   * the host and port (`api.example.com`, `localhost:9200`); a RegExp is
   * tested against the whole URL.
   */
  ignoreHosts?: (string | RegExp)[];
  /**
   * The port your own server listens on. A call to it from this machine,
   * such as a test client calling the app, is recorded as a request already
   * and is not recorded again as a call.
   */
  ownPort?: () => number | null | undefined;
}

/** A call on its way: where it started and what it was. */
interface Call {
  batch: Batch | undefined;
  started: number;
  method: string;
  url: string;
  host: string;
  headers: Record<string, unknown>;
  done: boolean;
}

interface Outcome {
  status?: number;
  headers?: Record<string, unknown>;
  error?: unknown;
}

/** What `fetch` (undici) publishes about a request. */
interface UndiciRequest {
  origin?: unknown;
  method?: string;
  path?: string;
  headers?: unknown;
}

/** What `http.request` publishes: the ClientRequest, read loosely. */
interface NodeRequest {
  method?: string;
  protocol?: string;
  host?: string;
  path?: string;
  getHeader?: (name: string) => unknown;
  getHeaders?: () => Record<string, unknown>;
  once?: (event: 'close', listener: () => void) => unknown;
}

/**
 * Records the HTTP calls your app makes: global `fetch`, and `http` or
 * `https` requests, which axios, got and most SDKs use. It listens on
 * Node's diagnostics channels, so no client needs wrapping; each call is
 * linked to the request or job that made it. Returns a function that stops
 * watching.
 *
 * A call is recorded when its response headers arrive (the duration is the
 * time to the response), or when it fails before that. HTTP/2 calls, such as
 * those of firebase-admin, aren't published by Node and aren't recorded.
 */
export function watchHttpClient(
  telescope: Telescope = defaultTelescope,
  options: HttpClientWatchOptions = {},
): () => void {
  const calls = new WeakMap<object, Call>();
  const ignored = options.ignoreHosts ?? [];

  const begin = (
    request: object,
    describe: () => Pick<Call, 'method' | 'url' | 'headers'>,
  ): Call | undefined => {
    if (!telescope.isEnabled) return undefined;
    const batch = telescope.currentBatch();
    if (batch?.muted) return undefined;
    const { method, url, headers } = describe();
    const host = hostOf(url);
    if (isIgnored(ignored, url, host)) return undefined;
    if (isOwnServer(url, options.ownPort?.())) return undefined;
    const call: Call = {
      batch,
      started: performance.now(),
      method: method.toUpperCase(),
      url,
      host,
      headers,
      done: false,
    };
    calls.set(request, call);
    return call;
  };

  const finish = (request: object, outcome: Outcome) => {
    const call = calls.get(request);
    if (!call || call.done) return;
    call.done = true;
    const durationMs = round(performance.now() - call.started);
    const redactor = telescope.redactor;
    const url = redactUrl(call.url, redactor);
    const error = outcome.error === undefined ? null : messageOf(outcome.error);
    telescope.runIn(call.batch, () =>
      telescope.record(
        'http',
        `${call.method} ${url}`,
        {
          method: call.method,
          url,
          host: call.host,
          status: outcome.status ?? null,
          durationMs,
          error,
          headers: redactor.redactHeaders(call.headers),
          responseHeaders: outcome.headers
            ? redactor.redactHeaders(outcome.headers)
            : null,
        },
        { status: outcome.status ?? null, durationMs, method: call.method },
      ),
    );
  };

  const handlers: Record<string, (message: unknown) => void> = {
    'undici:request:create': (message) => {
      const request = requestOf<UndiciRequest>(message);
      begin(request, () => ({
        method: request.method ?? 'GET',
        url: `${originOf(request.origin)}${request.path ?? ''}`,
        headers: headerObject(request.headers),
      }));
    },
    'undici:request:headers': (message) => {
      const { response } = message as {
        response?: { statusCode?: number; headers?: unknown };
      };
      finish(requestOf(message), {
        status: response?.statusCode,
        headers: headerObject(response?.headers),
      });
    },
    'undici:request:error': (message) =>
      finish(requestOf(message), { error: errorOf(message) }),
    'http.client.request.start': (message) => {
      const request = requestOf<NodeRequest>(message);
      const call = begin(request, () => ({
        method: request.method ?? 'GET',
        url: nodeUrl(request),
        headers: request.getHeaders?.() ?? {},
      }));
      // Node before 22.12 has no error channel: a call that ends without a
      // response is still recorded, without the reason. Listening for
      // `close` (not `error`) leaves the app's own error handling as it is.
      if (call)
        request.once?.('close', () =>
          finish(request, { error: 'Closed before a response' }),
        );
    },
    'http.client.response.finish': (message) => {
      const { response } = message as {
        response?: { statusCode?: number; headers?: Record<string, unknown> };
      };
      finish(requestOf(message), {
        status: response?.statusCode,
        headers: response?.headers ?? {},
      });
    },
    'http.client.request.error': (message) =>
      finish(requestOf(message), { error: errorOf(message) }),
  };

  // A failing subscriber would surface as an uncaught exception in the app,
  // so a watcher bug is reported and dropped, never thrown.
  const safe = Object.entries(handlers).map(
    ([name, handle]) =>
      [
        name,
        (message: unknown) => {
          try {
            handle(message);
          } catch (error) {
            telescope.reportError(error);
          }
        },
      ] as const,
  );
  for (const [name, handle] of safe) subscribe(name, handle);
  return () => {
    for (const [name, handle] of safe) unsubscribe(name, handle);
  };
}

const requestOf = <T extends object>(message: unknown): T =>
  ((message as { request?: T }).request ?? {}) as T;

const errorOf = (message: unknown): unknown =>
  (message as { error?: unknown }).error ?? 'Request failed';

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** undici gives the origin as a string or a URL. */
const originOf = (origin: unknown) =>
  (origin instanceof URL
    ? origin.origin
    : typeof origin === 'string'
      ? origin
      : ''
  ).replace(/\/+$/, '');

function nodeUrl(request: NodeRequest): string {
  const hostHeader = request.getHeader?.('host');
  const host =
    typeof hostHeader === 'string' && hostHeader ? hostHeader : request.host;
  return `${request.protocol ?? 'http:'}//${host ?? 'localhost'}${request.path ?? '/'}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

const LOOPBACK =
  /^(localhost|127(\.\d{1,3}){3}|\[::1\]|\[::ffff:127(\.\d{1,3}){3}\])$/i;

function isOwnServer(url: string, ownPort: number | null | undefined) {
  if (!ownPort) return false;
  try {
    const { hostname, port } = new URL(url);
    return LOOPBACK.test(hostname) && Number(port) === ownPort;
  } catch {
    return false;
  }
}

function isIgnored(
  ignored: (string | RegExp)[],
  url: string,
  host: string,
): boolean {
  const hostname = host.replace(/:\d+$/, '');
  return ignored.some((rule) =>
    typeof rule === 'string'
      ? rule.toLowerCase() === host.toLowerCase() ||
        rule.toLowerCase() === hostname.toLowerCase()
      : rule.test(url),
  );
}

/**
 * Headers as an object, from any shape undici gives them: an array of
 * names and values (strings or Buffers), or `name: value` lines.
 */
export function headerObject(raw: unknown): Record<string, unknown> {
  const headers: Record<string, string> = {};
  const add = (name: unknown, value: unknown) => {
    const key = String(name).trim().toLowerCase();
    if (!key) return;
    const text = String(value).trim();
    headers[key] = key in headers ? `${headers[key]}, ${text}` : text;
  };
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) add(raw[i], raw[i + 1]);
  } else if (typeof raw === 'string') {
    for (const line of raw.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon > 0) add(line.slice(0, colon), line.slice(colon + 1));
    }
  } else if (raw && typeof raw === 'object') {
    for (const [name, value] of Object.entries(raw)) add(name, value);
  }
  return headers;
}

/** The URL with its password and secret query values hidden. */
export function redactUrl(url: string, redactor: Redactor): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.password) parsed.password = HIDDEN;
  if (!parsed.search) return parsed.toString();
  const query = [...parsed.searchParams]
    .map(([key, value]) =>
      [key, redactor.isHiddenKey(key) ? HIDDEN : value]
        .map(encodeURIComponent)
        .join('='),
    )
    .join('&');
  const hash = parsed.hash;
  parsed.search = '';
  parsed.hash = '';
  return `${parsed.toString()}?${query}${hash}`;
}
