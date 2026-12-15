import { PrismaClient } from '../../test/generated/client';
import { PrismaStorage } from './prisma.storage';
import { storageSuite } from './storage.suite';

describe('PrismaStorage (SQLite)', () => {
  const prisma = new PrismaClient();

  afterAll(() => prisma.$disconnect());

  storageSuite(() => Promise.resolve(new PrismaStorage(prisma)));
});
