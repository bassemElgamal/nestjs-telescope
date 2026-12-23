import {
  FLUSH_DELAY_MS,
  FLUSH_SIZE,
  MAX_BATCH_ENTRIES,
  SUMMARY_MAX,
  Telescope,
  locationOf,
  type EntryInput,
} from './telescope';

const request = (summary = 'GET /x') => ({
  type: 'request' as const,
  summary,
  meta: { status: 200 },
  content: { uri: '/x' },
  startedAt: new Date('2026-12-15T10:00:00Z'),
});

describe('Telescope', () => {
  let telescope: Telescope;
  let written: EntryInput[][];

  beforeEach(() => {
    telescope = new Telescope();
    written = [];
    telescope.configure({
      enabled: true,
      writer: (entries) => {
        written.push(entries);
        return Promise.resolve();
      },
    });
  });

  afterEach(() => jest.useRealTimers());

  it('records nothing while it is off', async () => {
    telescope.configure({ enabled: false, writer: () => Promise.resolve() });
    telescope.record('log', 'hello', {});
    const batch = telescope.startBatch();
    telescope.closeBatch(batch, request());
    await telescope.drain();
    expect(telescope.isEnabled).toBe(false);
    expect(written).toEqual([]);
  });

  it('writes a request with what it recorded, the request first', async () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () => {
      telescope.record('query', 'User.findMany', { model: 'User' });
      telescope.record('log', 'LOG done', { level: 'log' });
    });
    expect(written).toEqual([]);

    telescope.closeBatch(batch, request());
    await telescope.drain();

    expect(written).toHaveLength(1);
    expect(written[0].map((entry) => [entry.type, entry.batchId])).toEqual([
      ['request', batch.id],
      ['query', batch.id],
      ['log', batch.id],
    ]);
    expect(written[0][0]).toMatchObject({
      summary: 'GET /x',
      status: 200,
      createdAt: new Date('2026-12-15T10:00:00Z'),
    });
  });

  it('keeps the batch of a request across awaits', async () => {
    const batch = telescope.startBatch();
    await telescope.run(batch, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      telescope.record('log', 'later', {});
    });
    expect(batch.entries.map((entry) => entry.batchId)).toEqual([batch.id]);
  });

  it('writes a request once, even when it ends twice', async () => {
    const batch = telescope.startBatch();
    telescope.closeBatch(batch, request());
    telescope.closeBatch(batch, request());
    await telescope.drain();
    expect(written).toHaveLength(1);
  });

  it('writes what a request records after it ended on its own, with its batch id', async () => {
    const batch = telescope.startBatch();
    telescope.closeBatch(batch, request());
    await telescope.drain();
    jest.useFakeTimers();
    telescope.run(batch, () => telescope.record('mail', 'to a', {}));
    expect(written).toHaveLength(1);

    jest.advanceTimersByTime(FLUSH_DELAY_MS);
    jest.useRealTimers();
    await telescope.drain();
    expect(written[1]).toEqual([
      expect.objectContaining({ type: 'mail', batchId: batch.id }),
    ]);
  });

  it('writes entries outside any request after a short delay, each in its own batch', async () => {
    jest.useFakeTimers();
    telescope.record('log', 'one', {});
    telescope.record('log', 'two', {});
    expect(written).toEqual([]);
    jest.advanceTimersByTime(FLUSH_DELAY_MS);
    jest.useRealTimers();
    await telescope.drain();
    expect(written).toHaveLength(1);
    const [one, two] = written[0];
    expect(one.batchId).not.toBe(two.batchId);
  });

  it(`writes at once when ${FLUSH_SIZE} entries are waiting`, async () => {
    jest.useFakeTimers();
    for (let i = 0; i < FLUSH_SIZE; i++) telescope.record('log', `${i}`, {});
    jest.useRealTimers();
    await telescope.drain();
    expect(written[0]).toHaveLength(FLUSH_SIZE);
  });

  it(`keeps at most ${MAX_BATCH_ENTRIES} entries of one request`, () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () => {
      for (let i = 0; i <= MAX_BATCH_ENTRIES; i++) {
        telescope.record('query', `${i}`, {});
      }
    });
    expect(batch.entries).toHaveLength(MAX_BATCH_ENTRIES);
  });

  it('hides secrets and keeps the summary to one short line', () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () =>
      telescope.record('log', `  a\n  b ${'x'.repeat(300)}`, {
        password: 'Secret123',
      }),
    );
    const [entry] = batch.entries;
    expect(entry.summary).toHaveLength(SUMMARY_MAX);
    expect(entry.summary.startsWith('a b x')).toBe(true);
    expect(entry.content).toEqual({ password: '********' });
  });

  it('never throws when a write fails, and reports it on stderr once a minute', async () => {
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    telescope.configure({
      enabled: true,
      writer: () => Promise.reject(new Error('table is missing')),
    });
    for (const summary of ['a', 'b']) {
      telescope.closeBatch(telescope.startBatch(), request(summary));
    }
    await telescope.drain();
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledWith(
      '[Telescope] could not record: table is missing\n',
    );
    stderr.mockRestore();
  });

  it('reports a writer that throws instead of rejecting', async () => {
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    telescope.configure({
      enabled: true,
      writer: () => {
        throw new Error('no connection');
      },
    });
    telescope.closeBatch(telescope.startBatch(), request());
    await telescope.drain();
    expect(stderr).toHaveBeenCalledWith(
      '[Telescope] could not record: no connection\n',
    );
    stderr.mockRestore();
  });

  it('never throws when content cannot be recorded', () => {
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const hostile = {
      get boom(): string {
        throw new Error('getter exploded');
      },
    };
    expect(() => telescope.record('log', 'x', hostile)).not.toThrow();
    expect(() =>
      telescope.closeBatch(telescope.startBatch(), {
        ...request(),
        content: hostile,
      }),
    ).not.toThrow();
    stderr.mockRestore();
  });

  it('records an exception with its class, message, location and stack', () => {
    class PaymentFailed extends Error {
      name = 'PaymentFailed';
    }
    const batch = telescope.startBatch();
    telescope.run(batch, () =>
      telescope.recordException(new PaymentFailed('card declined')),
    );
    expect(batch.entries[0]).toMatchObject({
      type: 'exception',
      summary: 'PaymentFailed: card declined',
      content: {
        class: 'PaymentFailed',
        message: 'card declined',
        location: expect.stringContaining('telescope.spec.ts') as string,
      },
    });
  });

  it('records nothing run inside mute(), and records again after it', () => {
    const outside = telescope.startBatch();
    telescope.run(outside, () => {
      const result = telescope.mute(() => {
        telescope.record('query', 'muted', {});
        telescope.recordException(new Error('muted'));
        return 'done';
      });
      expect(result).toBe('done');
      telescope.record('log', 'kept', {});
    });
    expect(outside.entries.map((entry) => entry.summary)).toEqual(['kept']);
  });

  it('records into the batch given, or outside every batch, with runIn()', async () => {
    const mine = telescope.startBatch();
    const other = telescope.startBatch();
    telescope.run(other, () => {
      telescope.runIn(mine, () => telescope.record('http', 'mine', {}));
      telescope.runIn(undefined, () => telescope.record('http', 'alone', {}));
    });
    await telescope.drain();

    expect(mine.entries.map((entry) => entry.summary)).toEqual(['mine']);
    expect(other.entries).toEqual([]);
    expect(written.flat().map((entry) => entry.summary)).toEqual(['alone']);
  });

  it('records nothing its writer does, so a write never records another', async () => {
    telescope.configure({
      enabled: true,
      writer: async (entries) => {
        written.push(entries);
        await Promise.resolve();
        telescope.record('http', 'the storage calling out', {});
      },
    });
    telescope.closeBatch(telescope.startBatch(), request());
    await telescope.drain();
    await new Promise((resolve) => setTimeout(resolve, FLUSH_DELAY_MS + 50));
    await telescope.drain();

    expect(written.flat().map((entry) => entry.summary)).toEqual(['GET /x']);
  });

  it('reports a watcher failure on stderr with reportError()', () => {
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    telescope.reportError(new Error('watcher broke'));
    expect(stderr).toHaveBeenCalledWith(
      '[Telescope] could not record: watcher broke\n',
    );
    stderr.mockRestore();
  });

  it('records the same error once, however often it is passed on', () => {
    const error = new Error('db down');
    const batch = telescope.startBatch();
    telescope.run(batch, () => {
      telescope.recordException(error);
      telescope.recordException(error);
      telescope.recordException(new Error('db down'));
    });
    expect(batch.entries.map((entry) => entry.type)).toEqual([
      'exception',
      'exception',
    ]);
  });

  it('records no exception while it is off', () => {
    telescope.configure({ enabled: false });
    const batch = telescope.startBatch();
    const error = new Error('early');
    telescope.run(batch, () => telescope.recordException(error));
    telescope.configure({ enabled: true });
    telescope.run(batch, () => telescope.recordException(error));
    expect(batch.entries).toHaveLength(1);
  });

  it('records a thrown value that is not an Error', () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () => telescope.recordException('plain text'));
    expect(batch.entries[0]).toMatchObject({
      summary: 'Error: plain text',
      content: { message: 'plain text' },
    });
  });

  it('puts how many queries ran, and their time, on the request', async () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () => {
      telescope.record('query', 'a', {}, { durationMs: 1.5 });
      telescope.record('query', 'b', {}, { durationMs: 2.25 });
      telescope.record('log', 'c', {});
    });
    telescope.closeBatch(batch, {
      ...request(),
      meta: { status: 201, method: 'POST', actorType: 'user', actorId: '4' },
    });
    await telescope.drain();
    expect(written[0][0]).toMatchObject({
      type: 'request',
      status: 201,
      method: 'POST',
      actorType: 'user',
      actorId: '4',
      queryCount: 2,
      content: { uri: '/x', queryCount: 2, queryMs: 3.75 },
    });
    expect(written[0][1]).toMatchObject({ type: 'query', durationMs: 1.5 });
  });

  it('counts every query of a batch, even past the entry limit', async () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () => {
      for (let i = 0; i <= MAX_BATCH_ENTRIES; i++) {
        telescope.record('query', `${i}`, {}, { durationMs: 1 });
      }
    });
    telescope.closeBatch(batch, request());
    await telescope.drain();
    expect(written[0][0].queryCount).toBe(MAX_BATCH_ENTRIES + 1);
  });

  describe('recordJob', () => {
    it('records a job run with its result and the queries it ran', async () => {
      const result = await telescope.recordJob('uploads:purge-stale', () => {
        telescope.record('query', 'Upload.findMany', {}, { durationMs: 4 });
        return Promise.resolve(3);
      });
      await telescope.drain();

      expect(result).toBe(3);
      const [job, query] = written[0];
      expect(job).toMatchObject({
        type: 'job',
        summary: 'uploads:purge-stale: done',
        queryCount: 1,
        content: {
          name: 'uploads:purge-stale',
          status: 'done',
          result: 3,
          error: null,
          queryCount: 1,
        },
      });
      expect(job.durationMs).toEqual(expect.any(Number));
      expect(query).toMatchObject({ type: 'query', batchId: job.batchId });
    });

    it('records a failed job and its exception, and still throws', async () => {
      await expect(
        telescope.recordJob('notifications:purge-expired', () =>
          Promise.reject(new Error('lock wait timeout')),
        ),
      ).rejects.toThrow('lock wait timeout');
      await telescope.drain();

      const [job, exception] = written[0];
      expect(job).toMatchObject({
        type: 'job',
        summary: 'notifications:purge-expired: failed: lock wait timeout',
        content: { status: 'failed', error: 'lock wait timeout', result: null },
      });
      expect(exception).toMatchObject({
        type: 'exception',
        batchId: job.batchId,
        summary: 'Error: lock wait timeout',
      });
    });

    it('says what a job that throws a non-Error value failed with', async () => {
      await expect(
        telescope.recordJob('odd', () =>
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test: a job that rejects with a value that is not an Error
          Promise.reject('just text'),
        ),
      ).rejects.toBe('just text');
      await telescope.drain();
      expect(written[0][0].summary).toBe('odd: failed: just text');
    });

    it('just runs the job while Telescope is off', async () => {
      telescope.configure({ enabled: false });
      expect(await telescope.recordJob('x', () => Promise.resolve('ok'))).toBe(
        'ok',
      );
      await telescope.drain();
      expect(written).toEqual([]);
    });
  });

  it('records mail, SMS and notifications, with why they failed', () => {
    const batch = telescope.startBatch();
    telescope.run(batch, () => {
      expect(telescope.currentBatch()).toBe(batch);
      telescope.recordMail({
        to: ['a@x.com', 'b@x.com'],
        subject: 'Welcome',
        html: '<p>Hi</p>',
        sender: 'smtp',
        error: new Error('refused'),
      });
      telescope.recordMail({ to: 'c@x.com', subject: 'Sent' });
      telescope.recordSms({
        to: '+201',
        text: 'Code 1234',
        error: 'no credit',
      });
      telescope.recordSms({ to: '+202', text: 'Hi' });
      telescope.recordNotification({ to: 'user #1', type: 'order.paid' });
    });
    expect(telescope.currentBatch()).toBeUndefined();
    expect(
      batch.entries.map((entry) => [entry.type, entry.summary, entry.content]),
    ).toEqual([
      [
        'mail',
        'a@x.com, b@x.com: Welcome',
        expect.objectContaining({
          html: '<p>Hi</p>',
          sender: 'smtp',
          error: 'refused',
        }),
      ],
      [
        'mail',
        'c@x.com: Sent',
        expect.objectContaining({ from: null, error: null }),
      ],
      [
        'sms',
        '+201: Code 1234',
        expect.objectContaining({ error: 'no credit' }),
      ],
      [
        'sms',
        '+202: Hi',
        expect.objectContaining({ sender: null, error: null }),
      ],
      [
        'notification',
        'user #1: order.paid',
        { to: 'user #1', type: 'order.paid', channel: null, data: null },
      ],
    ]);
  });

  it('uses the given slow-query threshold, 100 ms by default', () => {
    expect(telescope.slowQueryMs).toBe(100);
    telescope.configure({ enabled: true, slowQueryMs: 250 });
    expect(telescope.slowQueryMs).toBe(250);
  });
});

describe('locationOf', () => {
  it("finds the first frame of the app's own code", () => {
    const stack = [
      'Error: x',
      '    at Object.run (D:\\app\\node_modules\\lib\\index.js:1:1)',
      '    at node:internal/process/task_queues:105:5',
      '    at CitiesService.active (D:\\app\\src\\cities.service.ts:20:11)',
    ].join('\n');
    expect(locationOf(stack)).toBe(
      'CitiesService.active (D:\\app\\src\\cities.service.ts:20:11)',
    );
  });

  it('falls back to the first frame, or nothing', () => {
    expect(locationOf('Error\n    at node:internal/x:1:1')).toBe(
      'node:internal/x:1:1',
    );
    expect(locationOf(undefined)).toBeNull();
  });
});
