import { MemoryStorage } from './storage/memory.storage';
import { resolveOptions } from './resolve-options';

describe('resolveOptions', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.TELESCOPE_ENABLED;
    delete process.env.TELESCOPE_USERNAME;
    delete process.env.TELESCOPE_PASSWORD;
  });

  afterAll(() => (process.env = env));

  it('fills in the defaults', () => {
    const resolved = resolveOptions();
    expect(resolved).toMatchObject({
      enabled: false,
      path: 'telescope',
      pruneHours: 48,
      slowQueryMs: 100,
      recordExceptions: true,
      recordHttpClient: true,
      basicAuth: null,
      clientHeaders: {
        platform: ['x-app-platform', 'x-platform'],
        version: ['x-app-version'],
      },
    });
    expect(resolved.storage).toBeInstanceOf(MemoryStorage);
  });

  it('reads the switch and the password from the environment', () => {
    process.env.TELESCOPE_ENABLED = 'true';
    process.env.TELESCOPE_USERNAME = 'dev';
    process.env.TELESCOPE_PASSWORD = 'pw';
    expect(resolveOptions()).toMatchObject({
      enabled: true,
      basicAuth: { username: 'dev', password: 'pw' },
    });
    expect(resolveOptions({ basicAuth: false }).basicAuth).toBeNull();
    expect(resolveOptions({ enabled: false }).enabled).toBe(false);
  });

  it('needs both the username and the password', () => {
    process.env.TELESCOPE_USERNAME = 'dev';
    expect(resolveOptions().basicAuth).toBeNull();
  });

  it('trims slashes off the path', () => {
    expect(resolveOptions({ path: '/tools/telescope/' }).path).toBe(
      'tools/telescope',
    );
    expect(resolveOptions({ path: '/' }).path).toBe('telescope');
  });

  it('keeps the client headers given', () => {
    expect(
      resolveOptions({ clientHeaders: { platform: ['x-os'] } }).clientHeaders,
    ).toEqual({ platform: ['x-os'], version: ['x-app-version'] });
  });
});
