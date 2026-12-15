import { rmSync } from 'node:fs';

// A fresh SQLite file for every test run: the tests own it.
for (const file of ['test/prisma/test.db', 'test/prisma/test.db-journal']) {
  rmSync(file, { force: true });
}
