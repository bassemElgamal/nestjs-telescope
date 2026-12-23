import type { INestApplication } from '@nestjs/common';
import { telescope } from './core/telescope';
import { telescopeHandler } from './http/handler';
import { TelescopeService } from './telescope.service';
import { watchRequests } from './watchers/request.watcher';

/**
 * Starts recording requests and serves the page at `/<path>`. Call it in
 * main.ts right after `NestFactory.create()`, before other middleware, so
 * the timings cover the whole request. Does nothing while Telescope is off.
 *
 * ```ts
 * const app = await NestFactory.create(AppModule);
 * setupTelescope(app);
 * ```
 */
export function setupTelescope(app: INestApplication): void {
  let service: TelescopeService;
  try {
    service = app.get(TelescopeService);
  } catch {
    throw new Error(
      '@basemmohamed97/nestjs-telescope: import TelescopeModule.forRoot() in your root module before calling setupTelescope(app).',
    );
  }
  const type = app.getHttpAdapter().getType();
  if (type !== 'express') {
    throw new Error(
      `@basemmohamed97/nestjs-telescope works with @nestjs/platform-express; this app uses ${type}.`,
    );
  }
  const { options } = service;
  if (!options.enabled) return;
  service.useServer(app.getHttpServer() as { address(): unknown });
  app.use(
    watchRequests(telescope, {
      ownPath: `/${options.path}`,
      ignorePaths: options.raw.ignorePaths,
      areaOf: options.raw.areaOf,
      actorOf: options.raw.actorOf,
      clientHeaders: options.clientHeaders,
    }),
  );
  app.use(`/${options.path}`, telescopeHandler(service));
}
