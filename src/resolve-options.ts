import { MemoryStorage } from './storage/memory.storage';
import type { ResolvedOptions, TelescopeOptions } from './options';

/** The options with every default filled in. */
export function resolveOptions(
  options: TelescopeOptions = {},
): ResolvedOptions {
  const env = process.env;
  const fromEnv =
    env.TELESCOPE_USERNAME && env.TELESCOPE_PASSWORD
      ? { username: env.TELESCOPE_USERNAME, password: env.TELESCOPE_PASSWORD }
      : null;
  return {
    raw: options,
    enabled: options.enabled ?? env.TELESCOPE_ENABLED === 'true',
    path:
      (options.path ?? 'telescope').replace(/^\/+|\/+$/g, '') || 'telescope',
    storage: options.storage ?? new MemoryStorage(),
    pruneHours: options.pruneHours ?? 48,
    slowQueryMs: options.slowQueryMs ?? 100,
    recordExceptions: options.recordExceptions ?? true,
    recordHttpClient: options.recordHttpClient ?? true,
    basicAuth:
      options.basicAuth === false ? null : (options.basicAuth ?? fromEnv),
    clientHeaders: {
      platform: options.clientHeaders?.platform ?? [
        'x-app-platform',
        'x-platform',
      ],
      version: options.clientHeaders?.version ?? ['x-app-version'],
    },
  };
}
