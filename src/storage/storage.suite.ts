import type { EntryInput } from '../core/telescope';
import type { ListQuery, TelescopeStorage } from './storage';

/** An entry with every column, overridable. */
export const entry = (overrides: Partial<EntryInput> = {}): EntryInput => ({
  batchId: '00000000-0000-4000-8000-000000000001',
  type: 'request',
  summary: 'GET /things',
  status: 200,
  durationMs: 10,
  queryCount: 1,
  method: 'GET',
  area: null,
  platform: null,
  actorType: null,
  actorId: null,
  content: { uri: '/things' },
  createdAt: new Date('2026-12-15T10:00:00Z'),
  ...overrides,
});

const query = (overrides: Partial<ListQuery> = {}): ListQuery => ({
  sort: 'newest',
  page: 1,
  take: 50,
  ...overrides,
});

/**
 * The behavior every storage must have; run for the memory and the Prisma
 * storage, so both answer the page the same way.
 */
export function storageSuite(make: () => Promise<TelescopeStorage>) {
  let storage: TelescopeStorage;
  const summaries = async (q: Partial<ListQuery>) =>
    (await storage.list(query(q))).rows.map((row) => row.summary);

  beforeEach(async () => {
    storage = await make();
    await storage.clear();
    await storage.write([
      entry({ summary: 'GET /a', durationMs: 5, queryCount: 1 }),
      entry({
        summary: 'POST /b',
        method: 'POST',
        status: 422,
        durationMs: 900,
        queryCount: 30,
        area: 'admin',
        platform: 'ios',
        actorType: 'user',
        actorId: '12',
      }),
      entry({
        summary: 'GET /c',
        status: 500,
        durationMs: 40,
        queryCount: 3,
        area: 'mobile',
        platform: 'android',
        batchId: '00000000-0000-4000-8000-000000000002',
      }),
      entry({ type: 'query', summary: 'Thing.findMany', status: null }),
    ]);
  });

  it('lists the newest first, with the total', async () => {
    const { rows, total } = await storage.list(query({ type: 'request' }));
    expect(rows.map((row) => row.summary)).toEqual([
      'GET /c',
      'POST /b',
      'GET /a',
    ]);
    expect(total).toBe(3);
    expect(rows[0]).toMatchObject({ id: expect.any(Number) as number });
  });

  it('pages', async () => {
    const { rows, total } = await storage.list(
      query({ type: 'request', page: 2, take: 2 }),
    );
    expect(rows.map((row) => row.summary)).toEqual(['GET /a']);
    expect(total).toBe(3);
  });

  it('filters by every column', async () => {
    expect(await summaries({ search: 'POST' })).toEqual(['POST /b']);
    expect(await summaries({ status: 'failed' })).toEqual([
      'GET /c',
      'POST /b',
    ]);
    expect(await summaries({ status: '4xx' })).toEqual(['POST /b']);
    expect(await summaries({ status: '500' })).toEqual(['GET /c']);
    expect(await summaries({ method: 'POST' })).toEqual(['POST /b']);
    expect(await summaries({ area: 'mobile' })).toEqual(['GET /c']);
    expect(await summaries({ platform: 'ios' })).toEqual(['POST /b']);
    expect(await summaries({ actorType: 'user', actorId: '12' })).toEqual([
      'POST /b',
    ]);
    expect(await summaries({ minDuration: 40 })).toEqual(['GET /c', 'POST /b']);
    expect(await summaries({ minQueries: 3 })).toEqual(['GET /c', 'POST /b']);
    expect(
      await summaries({ batchId: '00000000-0000-4000-8000-000000000002' }),
    ).toEqual(['GET /c']);
  });

  it('sorts oldest, slowest and by query count', async () => {
    expect(await summaries({ type: 'request', sort: 'oldest' })).toEqual([
      'GET /a',
      'POST /b',
      'GET /c',
    ]);
    expect(await summaries({ sort: 'slowest' })).toEqual([
      'POST /b',
      'GET /c',
      'Thing.findMany',
      'GET /a',
    ]);
    expect(await summaries({ type: 'request', sort: 'queries' })).toEqual([
      'POST /b',
      'GET /c',
      'GET /a',
    ]);
  });

  it('finds one entry and the rest of its batch', async () => {
    const [first] = (await storage.list(query({ sort: 'oldest' }))).rows;
    expect(await storage.find(first.id)).toMatchObject({
      summary: 'GET /a',
      content: { uri: '/things' },
    });
    expect(await storage.find(999_999)).toBeNull();
    const rest = await storage.batch(first.batchId, first.id, 10);
    expect(rest.map((row) => row.summary)).toEqual([
      'POST /b',
      'Thing.findMany',
    ]);
  });

  it('counts by type and lists the areas and platforms', async () => {
    expect(await storage.counts()).toEqual({ request: 3, query: 1 });
    expect(await storage.facets()).toEqual({
      areas: ['admin', 'mobile'],
      platforms: ['android', 'ios'],
    });
  });

  it('groups exceptions by summary, the latest first', async () => {
    const at = (minute: number) => new Date(`2026-12-15T10:0${minute}:00Z`);
    await storage.write([
      entry({ type: 'exception', summary: 'Error: a', createdAt: at(1) }),
      entry({ type: 'exception', summary: 'Error: b', createdAt: at(2) }),
      entry({ type: 'exception', summary: 'Error: a', createdAt: at(3) }),
    ]);
    const groups = await storage.exceptionGroups(10);
    expect(groups.map((g) => [g.summary, g.count])).toEqual([
      ['Error: a', 2],
      ['Error: b', 1],
    ]);
    expect(new Date(groups[0].firstSeen)).toEqual(at(1));
    expect(new Date(groups[0].lastSeen)).toEqual(at(3));
    expect((await storage.find(groups[0].lastId))?.createdAt).toEqual(at(3));
    expect(await storage.exceptionGroups(1)).toHaveLength(1);
  });

  it('prunes old entries and clears them all', async () => {
    await storage.write([
      entry({ summary: 'old', createdAt: new Date('2026-12-01T00:00:00Z') }),
    ]);
    expect(await storage.prune(new Date('2026-12-10T00:00:00Z'))).toBe(1);
    expect(await storage.clear()).toBe(4);
    expect((await storage.list(query())).total).toBe(0);
  });
}
