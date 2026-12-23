import { channel } from 'node:diagnostics_channel';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HIDDEN, Redactor } from '../core/redact';
import { Telescope, type EntryInput } from '../core/telescope';
import {
  headerObject,
  redactUrl,
  watchHttpClient,
  type HttpClientWatchOptions,
} from './http-client.watcher';

/** A server that answers what the path asks for. */
function startServer(): Promise<Server> {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/kill')) return req.socket.destroy();
    res.setHeader('x-api-key', 'their-key');
    res.setHeader('x-request-id', 'r-1');
    res.statusCode = req.url?.startsWith('/missing') ? 404 : 200;
    res.end('ok');
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server)),
  );
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = await startServer();
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<number>((resolve, reject) => {
    http
      .get(url, { headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      })
      .on('error', reject);
  });

describe('HTTP client watcher', () => {
  let server: Server;
  let base: string;
  let telescope: Telescope;
  let written: EntryInput[];
  let stop: () => void;

  const watch = (options: HttpClientWatchOptions = {}) => {
    stop = watchHttpClient(telescope, options);
  };

  /** Runs `fn` as a request's batch and returns what it recorded. */
  const inBatch = async (fn: () => Promise<unknown>) => {
    const batch = telescope.startBatch();
    await telescope.run(batch, fn);
    return batch.entries;
  };

  beforeAll(async () => {
    server = await startServer();
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    written = [];
    telescope = new Telescope();
    telescope.configure({
      enabled: true,
      writer: (entries) => Promise.resolve(written.push(...entries)),
    });
    watch();
  });

  afterEach(() => stop());

  it('records a fetch call with its method, URL, status and duration', async () => {
    const entries = await inBatch(() =>
      fetch(`${base}/things?page=2`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }).then((res) => res.text()),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      type: 'http',
      summary: `POST ${base}/things?page=2`,
      status: 200,
      method: 'POST',
      durationMs: expect.any(Number) as unknown,
      content: {
        method: 'POST',
        url: `${base}/things?page=2`,
        host: base.replace('http://', ''),
        status: 200,
        error: null,
        headers: { 'content-type': 'application/json' },
        responseHeaders: { 'x-request-id': 'r-1' },
      },
    });
  });

  it('records an http.get call the same way', async () => {
    const entries = await inBatch(() => get(`${base}/missing`));

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      type: 'http',
      summary: `GET ${base}/missing`,
      status: 404,
      method: 'GET',
      content: {
        url: `${base}/missing`,
        status: 404,
        error: null,
        responseHeaders: { 'x-request-id': 'r-1' },
      },
    });
  });

  it('hides secret headers and query values, both ways', async () => {
    const [byFetch] = await inBatch(() =>
      fetch(`${base}/a?token=abc&api_key=k&page=1`, {
        headers: { authorization: 'Bearer s', 'api-key': 'k' },
      }).then((res) => res.text()),
    );
    const [byHttp] = await inBatch(() =>
      get(`${base}/b?secret=s`, { 'x-api-key': 'k', accept: 'text/plain' }),
    );

    expect(byFetch.summary).toBe(
      `GET ${base}/a?token=${HIDDEN}&api_key=${HIDDEN}&page=1`,
    );
    expect(byFetch.content).toMatchObject({
      headers: { authorization: HIDDEN, 'api-key': HIDDEN },
      responseHeaders: { 'x-api-key': HIDDEN },
    });
    expect(byHttp.content).toMatchObject({
      url: `${base}/b?secret=${HIDDEN}`,
      headers: { 'x-api-key': HIDDEN, accept: 'text/plain' },
      responseHeaders: { 'x-api-key': HIDDEN },
    });
  });

  it('records a call that gets no response, with why', async () => {
    const port = await closedPort();
    const entries = await inBatch(async () => {
      await fetch(`http://127.0.0.1:${port}/x`).catch(() => null);
      await get(`http://127.0.0.1:${port}/y`).catch(() => null);
      await fetch(`${base}/kill`).catch(() => null);
    });

    expect(entries.map((e) => [e.summary, e.status])).toEqual([
      [`GET http://127.0.0.1:${port}/x`, null],
      [`GET http://127.0.0.1:${port}/y`, null],
      [`GET ${base}/kill`, null],
    ]);
    const errors = entries.map(
      (e) => (e.content as { error: string | null }).error,
    );
    expect(errors[0]).toMatch(/ECONNREFUSED/);
    expect(errors[1]).toMatch(/ECONNREFUSED/);
    expect(errors[2]).toEqual(expect.any(String));
  });

  it('links each call to its own request, even on a reused connection', async () => {
    const first = await inBatch(() =>
      fetch(`${base}/one`).then((res) => res.text()),
    );
    const second = await inBatch(() =>
      fetch(`${base}/two`).then((res) => res.text()),
    );

    expect(first.map((e) => e.summary)).toEqual([`GET ${base}/one`]);
    expect(second.map((e) => e.summary)).toEqual([`GET ${base}/two`]);
  });

  it('records a call made outside any request on its own', async () => {
    await fetch(`${base}/alone`).then((res) => res.text());
    await telescope.drain();

    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      type: 'http',
      summary: `GET ${base}/alone`,
    });
  });

  it('records nothing in a muted batch or while off', async () => {
    await telescope.mute(() => fetch(`${base}/muted`).then((r) => r.text()));
    telescope.configure({ enabled: false });
    await fetch(`${base}/off`).then((res) => res.text());
    telescope.configure({
      enabled: true,
      writer: (entries) => Promise.resolve(written.push(...entries)),
    });
    await telescope.drain();

    expect(written).toEqual([]);
  });

  it('skips the hosts you ignore, by name or pattern', async () => {
    stop();
    watch({ ignoreHosts: ['127.0.0.1'] });
    const byName = await inBatch(() => get(`${base}/x`));
    stop();
    watch({ ignoreHosts: [/\/health$/] });
    const byPattern = await inBatch(() => get(`${base}/health`));
    const notMatched = await inBatch(() => get(`${base}/other`));

    expect(byName).toEqual([]);
    expect(byPattern).toEqual([]);
    expect(notMatched).toHaveLength(1);
  });

  it("skips calls to the app's own server, which are requests already", async () => {
    stop();
    const port = Number(new URL(base).port);
    watch({ ownPort: () => port });
    const own = await inBatch(() => get(`${base}/x`));
    const byName = await inBatch(() =>
      get(`http://localhost:${port}/x`).catch(() => null),
    );

    expect(own).toEqual([]);
    expect(byName).toEqual([]);
  });

  it('stops watching when told to', async () => {
    stop();
    const entries = await inBatch(() => get(`${base}/x`));
    watch();
    expect(entries).toEqual([]);
  });

  it('records a call whose request closes without a response or error', () => {
    const batch = telescope.startBatch();
    let close: () => void = () => undefined;
    const request = {
      method: 'get',
      protocol: 'https:',
      host: 'api.example.com',
      path: '/v1/x',
      getHeader: () => undefined,
      getHeaders: () => ({}),
      once: (_event: string, listener: () => void) => (close = listener),
    };
    telescope.run(batch, () =>
      channel('http.client.request.start').publish({ request }),
    );
    close();
    close(); // recorded once

    expect(batch.entries).toHaveLength(1);
    expect(batch.entries[0]).toMatchObject({
      summary: 'GET https://api.example.com/v1/x',
      status: null,
      content: { error: 'Closed before a response', responseHeaders: null },
    });
  });

  it('reads the older undici shapes: headers as lines, origin as a URL', () => {
    const batch = telescope.startBatch();
    const request = {
      origin: new URL('https://api.example.com'),
      path: '/v1/charges',
      headers: 'authorization: Bearer s\r\nx-trace: 1\r\n',
    };
    telescope.run(batch, () =>
      channel('undici:request:create').publish({ request }),
    );
    channel('undici:request:headers').publish({
      request,
      response: { statusCode: 201, headers: [Buffer.from('x-a'), 'b'] },
    });

    expect(batch.entries[0]).toMatchObject({
      summary: 'GET https://api.example.com/v1/charges',
      status: 201,
      content: {
        headers: { authorization: HIDDEN, 'x-trace': '1' },
        responseHeaders: { 'x-a': 'b' },
      },
    });
  });

  it('reports a watcher failure instead of throwing it into the app', () => {
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const request = {
      getHeader: () => {
        throw new Error('broken request');
      },
    };

    expect(() =>
      telescope.run(telescope.startBatch(), () =>
        channel('http.client.request.start').publish({ request }),
      ),
    ).not.toThrow();
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining('broken request'),
    );
    stderr.mockRestore();
  });

  it('ignores events for calls it never saw', () => {
    channel('undici:request:headers').publish({});
    channel('http.client.request.error').publish({ request: {} });
    expect(written).toEqual([]);
  });
});

describe('headerObject', () => {
  it('reads arrays, lines and objects, joining repeated headers', () => {
    expect(headerObject(['A', '1', 'a', Buffer.from('2'), 'lone'])).toEqual({
      a: '1, 2',
    });
    expect(headerObject('X-One: 1\nno colon\n: empty\nx-two:2')).toEqual({
      'x-one': '1',
      'x-two': '2',
    });
    expect(headerObject({ Accept: '*/*' })).toEqual({ accept: '*/*' });
    expect(headerObject(undefined)).toEqual({});
  });
});

describe('redactUrl', () => {
  const redactor = new Redactor();

  it('hides the password and secret query values, keeping the fragment', () => {
    expect(
      redactUrl('https://me:pw@api.example.com/p?a=1&token=t#top', redactor),
    ).toBe(`https://me:${HIDDEN}@api.example.com/p?a=1&token=${HIDDEN}#top`);
  });

  it('leaves a URL without secrets, or one it cannot read, as it is', () => {
    expect(redactUrl('https://api.example.com/p', redactor)).toBe(
      'https://api.example.com/p',
    );
    expect(redactUrl('not a url', redactor)).toBe('not a url');
  });
});
