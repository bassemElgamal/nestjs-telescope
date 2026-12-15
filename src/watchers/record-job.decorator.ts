import { telescope } from '../core/telescope';

/**
 * Records each run of a method as a Telescope job, with the queries, logs and
 * mail it caused. Put it under `@Cron()`, `@Interval()` or on any method that
 * runs in the background.
 *
 * ```ts
 * @Cron('0 * * * *')
 * @RecordJob('cleanup:expired-sessions')
 * async purgeSessions() { … }
 * ```
 */
export function RecordJob(name?: string): MethodDecorator {
  return (target, key, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (...args: unknown[]) => unknown;
    const jobName = name ?? `${target.constructor.name}.${String(key)}`;
    descriptor.value = function (this: unknown, ...args: unknown[]) {
      return telescope.recordJob(jobName, () => original.apply(this, args));
    };
    // Keep the metadata other decorators (such as @Cron) set on the method.
    for (const metaKey of Reflect.getMetadataKeys(original)) {
      Reflect.defineMetadata(
        metaKey,
        Reflect.getMetadata(metaKey, original),
        descriptor.value as object,
      );
    }
    return descriptor;
  };
}
