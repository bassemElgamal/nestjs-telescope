import express, { type Request, type Response } from 'express';
import request from 'supertest';
import { HIDDEN } from '../core/redact';
import { Telescope, type EntryInput } from '../core/telescope';
import {
  isIgnoredPath,
  watchRequests,
  type RequestWatcherOptions,
} from './request.watcher';

describe('request watcher', () => {
  let telescope: Telescope;
  let written: EntryInput[];

  const options = (
    overrides: Partial<RequestWatcherOptions> = {},
  ): RequestWatcherOptions => ({
    ownPath: '/telescope',
    clientHeaders: { platform: ['x-app-platform'], version: ['x-app-version'] },
    ...overrides,
  });

  /** Watcher first, then the body parser, as setupTelescope mounts it. */
  const appWith = (
    route: (req: Request, res: Response) => unknown,
    watcher: Partial<RequestWatcherOptions> = {},
    before: express.RequestHandler[] = [],
  ) => {
    const app = express();
    app.use(watchRequests(telescope, options(watcher)));
    app.use(express.json());
    for (const handler of before) app.use(handler);
    app.all('/things/:id', (req, res) => {
      void route(req, res);
    });
    return app;
  };

  const recorded = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await telescope.drain();
    return written;
  };

  const requestEntry = async () =>
    (await recorded()).find((entry) => entry.type === 'request')!;
  const content = (entry: EntryInput) =>
    entry.content as Record<string, unknown>;
  const withUser =
    (user: unknown): express.RequestHandler =>
    (req, _res, next) => {
      (req as { user?: unknown }).user = user;
      next();
    };

  beforeEach(() => {
    written = [];
    telescope = new Telescope();
    telescope.configure({
      enabled: true,
      writer: (entries) => {
        written.push(...entries);
        return Promise.resolve();
      },
    });
  });

  it('records the request, its JSON response and how long it took', async () => {
    const app = appWith((req, res) => res.status(201).json({ ok: true }));
    await request(app)
      .post('/things/7?x=1')
      .set('Authorization', 'Bearer secret')
      .send({ name: 'Ali', password: 'p' })
      .expect(201);

    const entry = await requestEntry();
    expect(entry).toMatchObject({
      summary: 'POST /things/7?x=1',
      status: 201,
      method: 'POST',
      queryCount: 0,
      area: null,
      platform: null,
      actorType: null,
    });
    expect(entry.durationMs).toEqual(expect.any(Number));
    expect(content(entry)).toMatchObject({
      uri: '/things/7?x=1',
      route: '/things/:id',
      payload: { name: 'Ali', password: HIDDEN },
      response: { ok: true },
      files: null,
      aborted: false,
    });
    expect(content(entry).headers).toMatchObject({ authorization: HIDDEN });
  });

  it('links what the handler records to the request, after the body parser', async () => {
    const app = appWith(async (req, res) => {
      await Promise.resolve();
      telescope.record('log', 'handled', {});
      res.json({});
    });
    await request(app).post('/things/1').send({ a: 1 }).expect(200);

    const entries = await recorded();
    const req = entries.find((entry) => entry.type === 'request')!;
    expect(entries.find((entry) => entry.type === 'log')?.batchId).toBe(
      req.batchId,
    );
  });

  it('records the platform, version and area', async () => {
    const app = appWith((req, res) => res.json({}), {
      areaOf: (req) => (req.path.startsWith('/things') ? 'things' : null),
    });
    await request(app)
      .get('/things/1')
      .set('X-App-Platform', 'ios')
      .set('X-App-Version', '2.1.0');

    const entry = await requestEntry();
    expect(entry).toMatchObject({ area: 'things', platform: 'ios' });
    expect(content(entry).client).toEqual({
      platform: 'ios',
      version: '2.1.0',
    });
  });

  it('takes the account from req.user, as Passport leaves it', async () => {
    const app = appWith((req, res) => res.json({}), {}, [
      withUser({ sub: 'b9e1', email: 'ali@example.com' }),
    ]);
    await request(app).get('/things/1');

    const entry = await requestEntry();
    expect(entry).toMatchObject({ actorType: 'user', actorId: 'b9e1' });
    expect(content(entry).actor).toEqual({
      type: 'user',
      id: 'b9e1',
      label: 'ali@example.com',
    });
  });

  it.each([
    [{ id: 4, type: 'admin' }, 'admin', '4'],
    [{ _id: 'x1' }, 'user', 'x1'],
    [{ name: 'no id' }, null, null],
    ['not an object', null, null],
  ])('reads the account %p', async (user, actorType, actorId) => {
    await request(
      appWith((req, res) => res.json({}), {}, [withUser(user)]),
    ).get('/things/1');
    expect(await requestEntry()).toMatchObject({ actorType, actorId });
  });

  it('uses actorOf when given, and survives one that throws', async () => {
    await request(
      appWith((req, res) => res.json({}), {
        actorOf: () => ({ type: 'customer', id: 9, label: 'Mona' }),
      }),
    ).get('/things/1');
    expect(await requestEntry()).toMatchObject({
      actorType: 'customer',
      actorId: '9',
    });

    written = [];
    await request(
      appWith((req, res) => res.json({}), {
        actorOf: () => {
          throw new Error('no session');
        },
        areaOf: () => {
          throw new Error('no area');
        },
      }),
    ).get('/things/1');
    expect(await requestEntry()).toMatchObject({ actorType: null, area: null });
  });

  it('lists uploaded files without their bytes', async () => {
    const upload: express.RequestHandler = (req, _res, next) => {
      Object.assign(req, {
        file: {
          fieldname: 'photo',
          originalname: 'a.jpg',
          mimetype: 'image/jpeg',
          size: 10,
        },
        files: { extra: [{ fieldname: 'extra' }] },
      });
      next();
    };
    await request(appWith((req, res) => res.json({}), {}, [upload])).post(
      '/things/1',
    );
    expect(content(await requestEntry()).files).toEqual([
      { field: 'photo', name: 'a.jpg', type: 'image/jpeg', size: 10 },
      { field: 'extra', name: null, type: null, size: null },
    ]);
  });

  it('shows a text body as JSON when it is JSON, as text otherwise, and bytes by size', async () => {
    await request(appWith((req, res) => res.send('{"a":1}'))).get('/things/1');
    expect(content(await requestEntry()).response).toEqual({ a: 1 });

    written = [];
    await request(appWith((req, res) => res.send('plain'))).get('/things/1');
    expect(content(await requestEntry()).response).toBe('plain');

    written = [];
    await request(appWith((req, res) => res.send(Buffer.from('abc')))).get(
      '/things/1',
    );
    expect(content(await requestEntry()).response).toBe('[3 bytes]');
  });

  it('records a request whose handler sent nothing back', async () => {
    await request(appWith((req, res) => res.status(204).end())).get(
      '/things/1',
    );
    expect(content(await requestEntry()).response).toBeNull();
  });

  it('records a request that no route matched', async () => {
    await request(appWith(() => undefined))
      .get('/nowhere')
      .expect(404);
    const entry = await requestEntry();
    expect(entry).toMatchObject({ status: 404 });
    expect(content(entry).route).toBeNull();
  });

  it("doesn't record its own page, the favicon or ignored paths", async () => {
    const app = express();
    app.use(
      watchRequests(
        telescope,
        options({ ignorePaths: ['/health', /^\/docs/] }),
      ),
    );
    app.use((req, res) => res.json({}));
    for (const path of [
      '/telescope',
      '/telescope/api/entries',
      '/favicon.ico',
      '/health',
      '/health/db',
      '/docs/x',
      '/healthy',
    ]) {
      await request(app).get(path);
    }
    const entries = await recorded();
    expect(entries.map((entry) => entry.summary)).toEqual(['GET /healthy']);
  });

  it("doesn't record what an ignored request runs, before or after the body parser", async () => {
    const app = express();
    app.use(watchRequests(telescope, options({ ignorePaths: ['/health'] })));
    app.use((req, _res, next) => {
      telescope.record('query', 'SELECT 1 before the body parser', {});
      next();
    });
    app.use(express.json());
    app.use((req, res) => {
      telescope.record('query', 'SELECT 1 after the body parser', {});
      res.json({});
    });
    await request(app).post('/health').send({ deep: true }).expect(200);
    await request(app).post('/telescope/api/entries').send({}).expect(200);
    expect(await recorded()).toEqual([]);
  });

  it('records nothing while Telescope is off', async () => {
    telescope.configure({ enabled: false });
    await request(appWith((req, res) => res.json({}))).get('/things/1');
    expect(await recorded()).toEqual([]);
  });

  it('knows which paths it ignores', () => {
    const own = { ownPath: '/telescope/', ignorePaths: ['/up/'] };
    expect(isIgnoredPath('/telescope', own)).toBe(true);
    expect(isIgnoredPath('/telescope/app.js', own)).toBe(true);
    expect(isIgnoredPath('/telescopes', own)).toBe(false);
    expect(isIgnoredPath('/up', own)).toBe(true);
    expect(isIgnoredPath('/up/db', own)).toBe(true);
    expect(isIgnoredPath('/upload', own)).toBe(false);
  });
});
