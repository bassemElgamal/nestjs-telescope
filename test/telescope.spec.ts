import {
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import {
  HIDDEN,
  MemoryStorage,
  PrismaStorage,
  setupTelescope,
  telescope,
  telescopeQueries,
  TelescopeModule,
  TelescopeService,
  type TelescopeOptions,
} from '../src';
import { PrismaClient } from './generated/client';

const base = new PrismaClient();
/** A service outside the app that its handlers call. */
let outside = '';
const prisma = base.$extends(telescopeQueries());

@Injectable()
class Things {
  list() {
    return prisma.thing.findMany();
  }
}

@Controller('things')
class ThingsController {
  constructor(private readonly things: Things) {}

  @Get()
  async list() {
    // Two queries of the same shape: an N+1 in miniature.
    await prisma.thing.findFirst({ where: { id: 1 } });
    await prisma.thing.findFirst({ where: { id: 2 } });
    return this.things.list();
  }

  @Get('outside')
  async callOutside() {
    const res = await fetch(`${outside}/rates?apiKey=k`);
    return { status: res.status, body: await res.text() };
  }

  @Get('broken')
  broken() {
    throw new Error('Database is down');
  }

  @Get(':id')
  one(@Param('id') id: string) {
    throw new NotFoundException(`No thing ${id}`);
  }
}

const BASIC = { username: 'dev', password: 's3cret' };
const basic = (username = BASIC.username, password = BASIC.password) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

async function appWith(
  options: TelescopeOptions,
  { prefix = 'api' }: { prefix?: string } = {},
): Promise<INestApplication> {
  @Module({
    imports: [TelescopeModule.forRoot(options)],
    controllers: [ThingsController],
    providers: [Things],
  })
  class AppModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  setupTelescope(app);
  app.setGlobalPrefix(prefix);
  await app.init();
  return app;
}

interface Entry {
  id: number;
  type: string;
  summary: string;
  preview: Record<string, unknown>;
  content?: Record<string, unknown>;
}

/** The `data` of a JSON answer, typed for the test. */
const dataOf = <T>(res: { body: unknown }) => (res.body as { data: T }).data;

/** Waits for the recorder to write what the last requests recorded. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  await telescope.drain();
};

describe('Telescope in a Nest app', () => {
  let app: INestApplication;
  let rates: Server;

  beforeAll(async () => {
    await base.thing.deleteMany();
    await base.thing.create({ data: { name: 'one' } });
    rates = http.createServer((_req, res) => res.end('1.5'));
    await new Promise<void>((resolve) => rates.listen(0, '127.0.0.1', resolve));
    outside = `http://127.0.0.1:${(rates.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    rates.closeAllConnections();
    rates.close();
  });

  afterEach(async () => {
    await app?.close();
  });

  afterAll(() => base.$disconnect());

  describe('with Prisma storage and basic auth', () => {
    beforeEach(async () => {
      app = await appWith({
        enabled: true,
        storage: new PrismaStorage(base),
        basicAuth: BASIC,
        appName: 'Shop',
        backLink: { url: '/admin', label: 'Admin' },
        areaOf: (req) => (req.path.startsWith('/api/things') ? 'things' : null),
      });
      await settle(); // the prune job that runs at startup
      await app.get(TelescopeService).clear();
    });

    const server = () => app.getHttpServer() as never;
    const authed = (path: string) =>
      request(server()).get(path).set('Authorization', basic());

    it('serves the page outside the global prefix, with a trailing slash', async () => {
      await request(server())
        .get('/telescope')
        .expect(301)
        .expect('Location', '/telescope/');
      const page = await request(server()).get('/telescope/').expect(200);
      expect(page.type).toBe('text/html');
      expect(page.text).toContain('<script src="app.js"></script>');
      await request(server())
        .get('/telescope/app.js')
        .expect(200)
        .expect('Content-Type', /javascript/);
      await request(server()).get('/telescope/app.css').expect(200);
      await request(server()).get('/telescope/favicon.svg').expect(200);
    });

    it('tells the page how to sign in, without a password', async () => {
      const res = await request(server())
        .get('/telescope/api/settings')
        .expect(200);
      expect(res.body).toEqual({
        data: {
          appName: 'Shop',
          backLink: { url: '/admin', label: 'Admin' },
          pruneHours: 48,
          slowQueryMs: 100,
          auth: { basic: true, token: false, localOnly: false },
        },
      });
    });

    it('asks for the password at /login, then sends the browser to the page', async () => {
      await request(server())
        .get('/telescope/login')
        .expect(401)
        .expect('WWW-Authenticate', /^Basic realm="Telescope"/);
      await request(server())
        .get('/telescope/login')
        .set('Authorization', basic())
        .expect(302)
        .expect('Location', './');
    });

    it('refuses the API without the right password', async () => {
      await request(server()).get('/telescope/api/entries').expect(401);
      await request(server())
        .get('/telescope/api/entries')
        .set('Authorization', basic('dev', 'wrong'))
        .expect(401, { message: 'Sign in to open Telescope.' });
    });

    it('records a request with its queries, and shows them together', async () => {
      await request(server()).get('/api/things').expect(200);
      await settle();

      const list = dataOf<{ entries: Entry[] }>(
        await authed('/telescope/api/entries?type=request').expect(200),
      );
      expect(list).toMatchObject({
        page: 1,
        take: 50,
        total: 1,
        hasMore: false,
      });
      const [entry] = list.entries;
      expect(entry).toMatchObject({
        type: 'request',
        summary: 'GET /api/things',
        status: 200,
        queryCount: 3,
        method: 'GET',
        area: 'things',
        preview: { uri: '/api/things', route: '/api/things' },
      });

      const detail = dataOf<{ entry: Entry; batch: Entry[] }>(
        await authed(`/telescope/api/entries/${entry.id}`).expect(200),
      );
      expect(detail.entry.content).toMatchObject({
        response: [{ name: 'one' }],
      });
      const queries = detail.batch.filter((item) => item.type === 'query');
      expect(queries).toHaveLength(3);
      // The same statement with other values has the same fingerprint.
      expect(queries[0].preview.fingerprint).toBe(
        queries[1].preview.fingerprint,
      );
      expect(queries[0].preview.fingerprint).not.toBe(
        queries[2].preview.fingerprint,
      );
    });

    it('records the HTTP calls a request makes, with the request', async () => {
      await request(server()).get('/api/things/outside').expect(200);
      await settle();

      const list = dataOf<{ entries: (Entry & { status: number })[] }>(
        await authed('/telescope/api/entries?type=http').expect(200),
      );
      // Only the app's call: the test's own calls to the app are requests.
      expect(list.entries).toHaveLength(1);
      const [call] = list.entries;
      expect(call).toMatchObject({
        type: 'http',
        summary: `GET ${outside}/rates?apiKey=${HIDDEN}`,
        status: 200,
        method: 'GET',
        preview: {
          method: 'GET',
          url: `${outside}/rates?apiKey=${HIDDEN}`,
          host: outside.replace('http://', ''),
          status: 200,
          error: null,
        },
      });

      const detail = dataOf<{ entry: Entry; batch: Entry[] }>(
        await authed(`/telescope/api/entries/${call.id}`).expect(200),
      );
      expect(detail.batch.map((item) => item.summary)).toContain(
        'GET /api/things/outside',
      );
    });

    it("doesn't record its own requests or Telescope's writes", async () => {
      await authed('/telescope/api/entries');
      await authed('/telescope/');
      await settle();
      const counts = await authed('/telescope/api/counts').expect(200);
      expect(dataOf(counts)).toEqual({});
    });

    it('records errors that become a 500, but not expected ones', async () => {
      await request(server()).get('/api/things/broken').expect(500);
      await request(server()).get('/api/things/7').expect(404);
      await settle();

      const counts = await authed('/telescope/api/counts').expect(200);
      expect(dataOf(counts)).toEqual({ request: 2, exception: 1 });
      const groups = await authed('/telescope/api/exceptions').expect(200);
      expect(dataOf(groups)).toEqual([
        expect.objectContaining({
          summary: 'Error: Database is down',
          count: 1,
        }),
      ]);
      const failed = await authed(
        '/telescope/api/entries?type=request&status=5xx',
      );
      expect(
        dataOf<{ entries: Entry[] }>(failed).entries.map((e) => e.summary),
      ).toEqual(['GET /api/things/broken']);
    });

    it('lists the areas recorded, for the filters', async () => {
      await request(server()).get('/api/things');
      await request(server()).get('/api/elsewhere');
      await settle();
      const facets = await authed('/telescope/api/facets').expect(200);
      expect(dataOf(facets)).toEqual({ areas: ['things'], platforms: [] });
    });

    it('answers 422 to filters it cannot read', async () => {
      const res = await authed(
        '/telescope/api/entries?type=nope&status=9xx&sort=random&page=0',
      ).expect(422);
      const { errors } = res.body as { errors: Record<string, string[]> };
      expect(Object.keys(errors).sort()).toEqual([
        'page',
        'sort',
        'status',
        'type',
      ]);
    });

    it('answers 404 to an entry that is gone and to unknown routes', async () => {
      await authed('/telescope/api/entries/999999').expect(404, {
        message: 'This entry is gone.',
      });
      await authed('/telescope/api/nothing').expect(404);
      await authed('/telescope/nothing.txt').expect(404);
    });

    it('clears every entry', async () => {
      await request(server()).get('/api/things');
      await settle();
      const cleared = await request(server())
        .delete('/telescope/api/entries')
        .set('Authorization', basic())
        .expect(200);
      expect(dataOf<{ deleted: number }>(cleared).deleted).toBeGreaterThan(0);
      expect(dataOf(await authed('/telescope/api/counts'))).toEqual({});
    });

    it('prunes entries older than pruneHours', async () => {
      await request(server()).get('/api/things');
      await settle();
      const service = app.get(TelescopeService);
      expect(await service.prune(new Date(Date.now() - 3_600_000))).toBe(0);
      expect(
        await service.prune(new Date(Date.now() + 49 * 3_600_000)),
      ).toBeGreaterThan(0);
    });
  });

  describe('with an authorize check', () => {
    beforeEach(async () => {
      app = await appWith({
        enabled: true,
        storage: new MemoryStorage(),
        basicAuth: false,
        authorize: async (req) => {
          // A real check reads the database: Telescope doesn't record that.
          await prisma.thing.count();
          if (req.headers.authorization === 'Bearer boom') throw new Error('x');
          return req.headers.authorization === 'Bearer admin';
        },
      });
      await settle(); // the prune job that runs at startup
    });

    it("doesn't record the queries your check runs", async () => {
      const server = app.getHttpServer() as never;
      await request(server)
        .get('/telescope/api/counts')
        .set('Authorization', 'Bearer admin')
        .expect(200);
      await settle();
      const counts = await request(server)
        .get('/telescope/api/counts')
        .set('Authorization', 'Bearer admin');
      expect(dataOf(counts)).toEqual({ job: 1 });
    });

    it('lets in whoever your check allows', async () => {
      const server = app.getHttpServer() as never;
      await request(server)
        .get('/telescope/api/counts')
        .set('Authorization', 'Bearer admin')
        .expect(200);
      await request(server)
        .get('/telescope/api/counts')
        .set('Authorization', 'Bearer user')
        .expect(401);
      await request(server)
        .get('/telescope/api/counts')
        .set('Authorization', 'Bearer boom')
        .expect(401);
      const settings = await request(server).get('/telescope/api/settings');
      expect(dataOf<{ auth: unknown }>(settings).auth).toEqual({
        basic: false,
        token: true,
        localOnly: false,
      });
    });
  });

  describe('with nothing set up to sign in', () => {
    beforeEach(async () => {
      app = await appWith({ enabled: true, basicAuth: false, path: '/debug/' });
    });

    it('opens on this machine only, at the path given', async () => {
      const server = app.getHttpServer() as never;
      await request(server).get('/debug/api/counts').expect(200);
      await request(server)
        .get('/debug/api/counts')
        .set('X-Forwarded-For', '203.0.113.9')
        .expect(401);
    });
  });

  describe('with recordExceptions off', () => {
    beforeEach(async () => {
      app = await appWith({
        enabled: true,
        basicAuth: false,
        recordExceptions: false,
      });
    });

    it('leaves exceptions to your own filter', async () => {
      const server = app.getHttpServer() as never;
      await request(server).get('/api/things/broken').expect(500);
      await settle();
      const counts = await request(server).get('/telescope/api/counts');
      const byType = dataOf<Record<string, number>>(counts);
      expect(byType.request).toBe(1);
      expect(byType.exception).toBeUndefined();
    });
  });

  describe('with recordHttpClient off', () => {
    beforeEach(async () => {
      app = await appWith({
        enabled: true,
        basicAuth: false,
        recordHttpClient: false,
      });
    });

    it('records the request but not the calls it makes', async () => {
      const server = app.getHttpServer() as never;
      await request(server).get('/api/things/outside').expect(200);
      await settle();
      const counts = await request(server).get('/telescope/api/counts');
      const byType = dataOf<Record<string, number>>(counts);
      expect(byType.request).toBe(1);
      expect(byType.http).toBeUndefined();
    });
  });

  describe('while off', () => {
    beforeEach(async () => {
      app = await appWith({ enabled: false });
    });

    it('serves nothing and records nothing', async () => {
      const server = app.getHttpServer() as never;
      await request(server).get('/telescope/').expect(404);
      await request(server).get('/api/things').expect(200);
      expect(app.get(TelescopeService).enabled).toBe(false);
    });
  });

  it('takes its options from a factory, with forRootAsync', async () => {
    @Injectable()
    class Config {
      readonly path = 'inspect';
    }
    @Module({ providers: [Config], exports: [Config] })
    class ConfigModule {}
    @Module({
      imports: [
        TelescopeModule.forRootAsync({
          imports: [ConfigModule],
          inject: [Config],
          useFactory: (config: Config) => ({
            enabled: true,
            path: config.path,
            basicAuth: false,
          }),
        }),
      ],
    })
    class AsyncModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AsyncModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    setupTelescope(app);
    await app.init();
    await request(app.getHttpServer() as never)
      .get('/inspect/api/settings')
      .expect(200);
  });

  it('answers 500 when its storage fails, without crashing the app', async () => {
    const storage = new MemoryStorage();
    jest.spyOn(storage, 'counts').mockRejectedValue(new Error('disk full'));
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    app = await appWith({ enabled: true, basicAuth: false, storage });
    await request(app.getHttpServer() as never)
      .get('/telescope/api/counts')
      .expect(500, { message: 'Telescope could not read its entries.' });
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    stderr.mockRestore();
  });

  it('says it needs Express on another platform', async () => {
    app = await appWith({ enabled: true });
    jest
      .spyOn(app, 'getHttpAdapter')
      .mockReturnValue({ getType: () => 'fastify' } as never);
    expect(() => setupTelescope(app)).toThrow(/this app uses fastify/);
    jest.restoreAllMocks();
  });

  it('says what is missing when the module was not imported', async () => {
    @Module({})
    class Empty {}
    const moduleRef = await Test.createTestingModule({
      imports: [Empty],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    expect(() => setupTelescope(app)).toThrow(
      /import TelescopeModule\.forRoot\(\)/,
    );
  });
});
