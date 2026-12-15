import { Prisma } from '../../test/generated/client';
import { fingerprint, telescopeQueries, watchQuery } from './query.watcher';
import { HIDDEN } from '../core/redact';
import { Telescope } from '../core/telescope';

describe('query watcher', () => {
  let telescope: Telescope;

  const recordInBatch = async (operation: Parameters<typeof watchQuery>[1]) => {
    const batch = telescope.startBatch();
    const result = await telescope.run(batch, () =>
      watchQuery(telescope, operation),
    );
    return { result, entries: batch.entries };
  };

  beforeEach(() => {
    telescope = new Telescope();
    telescope.configure({ enabled: true, slowQueryMs: 50 });
  });

  it('is a named Prisma extension', () => {
    expect(telescopeQueries(telescope)).toEqual({
      name: 'telescope',
      query: { $allOperations: expect.any(Function) as unknown },
    });
  });

  it('records a model operation with its arguments, hiding secrets', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 1 }]);
    const args = { where: { email: 'a@b.com', passwordHash: 'h' } };
    const { result, entries } = await recordInBatch({
      model: 'Admin',
      operation: 'findFirst',
      args,
      query,
    });

    expect(result).toEqual([{ id: 1 }]);
    expect(query).toHaveBeenCalledWith(args);
    expect(entries[0]).toMatchObject({
      type: 'query',
      summary: 'Admin.findFirst',
      content: {
        model: 'Admin',
        operation: 'findFirst',
        sql: null,
        bindings: null,
        args: { where: { email: 'a@b.com', passwordHash: HIDDEN } },
        slow: false,
        error: null,
      },
    });
  });

  it('keeps how long it took as a column, for sorting', async () => {
    const { entries } = await recordInBatch({
      model: 'City',
      operation: 'findMany',
      args: {},
      query: jest.fn().mockResolvedValue([]),
    });
    expect(entries[0].durationMs).toEqual(expect.any(Number));
  });

  it('gives the same statement with other values the same fingerprint', () => {
    const one = fingerprint('User', 'findUnique', {
      where: { id: 1 },
      select: { name: true, city: { select: { id: true } } },
    });
    const two = fingerprint('User', 'findUnique', {
      select: { city: { select: { id: true } }, name: false },
      where: { id: 2 },
    });
    expect(one).toBe(two);
    expect(one).toBe(
      'User.findUnique {"select":{"city":{"select":{"id":"?"}},"name":"?"},"where":{"id":"?"}}',
    );
    expect(
      fingerprint('User', 'findUnique', { where: { email: 'a' } }),
    ).not.toBe(one);
  });

  it('fingerprints lists, dates, decimals, raw SQL and deep arguments', () => {
    expect(
      fingerprint('Order', 'findMany', {
        where: {
          id: { in: [1, 2, 3] },
          at: new Date(),
          total: new Prisma.Decimal('9.5'),
          file: Buffer.from('x'),
        },
      }),
    ).toBe(
      'Order.findMany {"where":{"at":"?","file":"?","id":{"in":["?"]},"total":"?"}}',
    );
    expect(fingerprint(undefined, '$queryRaw', 'SELECT ?')).toBe(
      '$queryRaw SELECT ?',
    );
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 12; i++) deep = { next: deep };
    expect(fingerprint('A', 'b', deep)).toContain('"…"');
    expect(fingerprint('A', 'b', { ['k'.repeat(600)]: 1 })).toHaveLength(500);
  });

  it('records the SQL and bindings of a tagged raw query', async () => {
    const { entries } = await recordInBatch({
      operation: '$queryRaw',
      args: { strings: ['SELECT * FROM users WHERE id = ', ''], values: [5] },
      query: jest.fn().mockResolvedValue([]),
    });
    expect(entries[0]).toMatchObject({
      summary: 'SELECT * FROM users WHERE id = ?',
      content: {
        model: null,
        sql: 'SELECT * FROM users WHERE id = ?',
        bindings: [5],
        args: null,
      },
    });
  });

  it('records the SQL and bindings of an unsafe raw query', async () => {
    const { entries } = await recordInBatch({
      operation: '$executeRawUnsafe',
      args: ['DELETE FROM x WHERE id = ?', 3],
      query: jest.fn().mockResolvedValue(1),
    });
    expect(entries[0].content).toMatchObject({
      sql: 'DELETE FROM x WHERE id = ?',
      bindings: [3],
    });
  });

  it('records a raw query it cannot read as an operation', async () => {
    const { entries } = await recordInBatch({
      operation: '$queryRaw',
      args: { other: true },
      query: jest.fn().mockResolvedValue([]),
    });
    expect(entries[0]).toMatchObject({
      summary: '$queryRaw',
      content: { sql: null, args: { other: true } },
    });
  });

  it('flags a query slower than the threshold', async () => {
    const now = jest
      .spyOn(process.hrtime, 'bigint')
      .mockReturnValueOnce(0n)
      .mockReturnValueOnce(75_456_000n);
    const { entries } = await recordInBatch({
      model: 'User',
      operation: 'count',
      args: {},
      query: jest.fn().mockResolvedValue(3),
    });
    now.mockRestore();
    expect(entries[0].content).toMatchObject({ durationMs: 75.46, slow: true });
  });

  it('records a failed query and rethrows its error', async () => {
    const failure = new Error('Unique constraint failed');
    const batch = telescope.startBatch();
    await expect(
      telescope.run(batch, () =>
        watchQuery(telescope, {
          model: 'User',
          operation: 'create',
          args: undefined,
          query: jest.fn().mockRejectedValue(failure),
        }),
      ),
    ).rejects.toBe(failure);
    expect(batch.entries[0].content).toMatchObject({
      args: null,
      error: 'Unique constraint failed',
    });
  });

  it("doesn't record its own writes, or anything while Telescope is off", async () => {
    const query = jest.fn().mockResolvedValue({ count: 1 });
    const own = await recordInBatch({
      model: 'TelescopeEntry',
      operation: 'createMany',
      args: {},
      query,
    });
    expect(own.entries).toEqual([]);

    telescope.configure({ enabled: false });
    const off = await recordInBatch({
      model: 'User',
      operation: 'count',
      args: {},
      query,
    });
    expect(off.entries).toEqual([]);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
