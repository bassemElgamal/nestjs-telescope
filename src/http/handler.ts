import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import type { TelescopeService } from '../telescope.service';
import { isAllowed, basicAuthPasses } from './auth';
import { parseListQuery } from './list-query';

const ASSET_TYPES: Record<string, string> = {
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'app.css': 'text/css; charset=utf-8',
  'favicon.svg': 'image/svg+xml',
};

/** The page's files: in dist/assets once built, in assets/ in this repo. */
export function assetsDir(): string {
  const built = join(__dirname, '..', 'assets');
  return existsSync(join(built, 'index.html'))
    ? built
    : join(__dirname, '..', '..', 'assets');
}

type Handler = (req: Request, res: Response) => unknown;

/**
 * Serves the page and its API under the path it is mounted on. It answers
 * outside Nest's routing on purpose: your global prefix, pipes,
 * interceptors and response wrappers don't apply to it.
 */
export function telescopeHandler(service: TelescopeService) {
  const dir = assetsDir();
  const assets = new Map(
    Object.keys(ASSET_TYPES).map((name) => [
      name,
      readFileSync(join(dir, name)),
    ]),
  );

  const sendAsset = (res: Response, name: string) => {
    res.setHeader('Content-Type', ASSET_TYPES[name]);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.end(assets.get(name));
  };

  const json = (res: Response, status: number, body: unknown) => {
    res.status(status);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  };

  const api: Record<string, Handler> = {
    'GET entries': async (req, res) => {
      const { query, errors } = parseListQuery(req.query);
      if (errors)
        return json(res, 422, {
          message: 'Some filters are not valid.',
          errors,
        });
      json(res, 200, { data: await service.list(query!) });
    },
    'GET counts': async (_req, res) =>
      json(res, 200, { data: await service.counts() }),
    'GET facets': async (_req, res) =>
      json(res, 200, { data: await service.facets() }),
    'GET exceptions': async (_req, res) =>
      json(res, 200, { data: await service.exceptionGroups() }),
    'DELETE entries': async (_req, res) =>
      json(res, 200, {
        message: 'Telescope entries were cleared.',
        data: { deleted: await service.clear() },
      }),
  };

  const handle = async (req: Request, res: Response): Promise<void> => {
    // `req.path` is relative to where the handler is mounted.
    const path = req.path.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && path === '/') {
      if (!req.originalUrl.split('?')[0].endsWith('/')) {
        // The page loads its files relative to itself: it needs the slash.
        return res.redirect(301, `${req.originalUrl.split('?')[0]}/`);
      }
      return sendAsset(res, 'index.html');
    }
    const file = path.slice(1);
    if (req.method === 'GET' && file in ASSET_TYPES)
      return sendAsset(res, file);

    if (req.method === 'GET' && path === '/api/settings') {
      return json(res, 200, { data: service.settings() });
    }
    if (req.method === 'GET' && path === '/login') {
      // The browser asks for the basic-auth password, then remembers it for
      // the page's API calls.
      if (service.options.basicAuth && !basicAuthPasses(req, service.options)) {
        res.setHeader(
          'WWW-Authenticate',
          'Basic realm="Telescope", charset="UTF-8"',
        );
        return json(res, 401, { message: 'Sign in to open Telescope.' });
      }
      return res.redirect(302, './');
    }

    const api_ = /^\/api\/(.+)$/.exec(path);
    if (!api_) return json(res, 404, { message: 'Not found.' });
    if (!(await isAllowed(req, service.options))) {
      return json(res, 401, { message: 'Sign in to open Telescope.' });
    }
    const entry = /^entries\/(\d{1,10})$/.exec(api_[1]);
    if (entry && req.method === 'GET') {
      const found = await service.find(Number(entry[1]));
      if (!found) return json(res, 404, { message: 'This entry is gone.' });
      return json(res, 200, { data: found });
    }
    const route = api[`${req.method} ${api_[1]}`];
    if (!route) return json(res, 404, { message: 'Not found.' });
    await route(req, res);
  };

  return (req: Request, res: Response, next: NextFunction) => {
    if (!service.enabled) return next();
    handle(req, res).catch((error: unknown) => {
      process.stderr.write(
        `[Telescope] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
      if (!res.headersSent)
        json(res, 500, { message: 'Telescope could not read its entries.' });
    });
  };
}
