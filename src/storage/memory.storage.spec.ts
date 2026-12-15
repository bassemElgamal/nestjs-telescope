import { MemoryStorage } from './memory.storage';
import { entry, storageSuite } from './storage.suite';

describe('MemoryStorage', () => {
  storageSuite(() => Promise.resolve(new MemoryStorage()));

  it('keeps only the latest entries', async () => {
    const storage = new MemoryStorage(2);
    await storage.write([
      entry({ summary: 'one' }),
      entry({ summary: 'two' }),
      entry({ summary: 'three' }),
    ]);
    const { rows } = await storage.list({ sort: 'newest', page: 1, take: 10 });
    expect(rows.map((row) => row.summary)).toEqual(['three', 'two']);
  });
});
