export {
  telescope,
  Telescope,
  ENTRY_TYPES,
  locationOf,
} from './core/telescope';
export type {
  EntryType,
  EntryInput,
  EntryMeta,
  MailRecord,
  SmsRecord,
  NotificationRecord,
} from './core/telescope';
export {
  Redactor,
  HIDDEN,
  DEFAULT_HIDDEN_KEYS,
  DEFAULT_HIDDEN_HEADERS,
} from './core/redact';
export type { TelescopeOptions, TelescopeActor } from './options';
export {
  TelescopeModule,
  type TelescopeAsyncOptions,
} from './telescope.module';
export { TelescopeService } from './telescope.service';
export { setupTelescope } from './setup';
export { MemoryStorage } from './storage/memory.storage';
export {
  PrismaStorage,
  type PrismaWithTelescope,
  type TelescopeEntryDelegate,
} from './storage/prisma.storage';
export type {
  TelescopeStorage,
  StoredEntry,
  ListQuery,
  ExceptionGroup,
} from './storage/storage';
export { telescopeQueries, fingerprint } from './watchers/query.watcher';
export {
  watchHttpClient,
  type HttpClientWatchOptions,
} from './watchers/http-client.watcher';
export { TelescopeLogger } from './watchers/telescope.logger';
export { TelescopeExceptionInterceptor } from './watchers/exception.interceptor';
export { RecordJob } from './watchers/record-job.decorator';
