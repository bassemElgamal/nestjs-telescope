import type { NextFunction, Request, Response } from 'express';
import { round, type Batch, type Telescope } from '../core/telescope';
import type { TelescopeActor, TelescopeOptions } from '../options';

interface UploadedFile {
  fieldname?: string;
  originalname?: string;
  mimetype?: string;
  size?: number;
}

/** What multer leaves on the request, read loosely: any upload field works. */
type Uploads = {
  file?: UploadedFile;
  files?: UploadedFile[] | Record<string, UploadedFile[]>;
};

export interface RequestWatcherOptions {
  /** Telescope's own path, such as `/telescope`: never recorded. */
  ownPath: string;
  ignorePaths?: (string | RegExp)[];
  areaOf?: TelescopeOptions['areaOf'];
  actorOf?: TelescopeOptions['actorOf'];
  clientHeaders: { platform: string[]; version: string[] };
}

const DEFAULT_IGNORED = [/^\/favicon\.ico$/];

export function isIgnoredPath(
  path: string,
  options: Pick<RequestWatcherOptions, 'ownPath' | 'ignorePaths'>,
): boolean {
  const own = options.ownPath.replace(/\/+$/, '');
  if (path === own || path.startsWith(`${own}/`)) return true;
  return [...DEFAULT_IGNORED, ...(options.ignorePaths ?? [])].some(
    (pattern) => {
      if (typeof pattern !== 'string') return pattern.test(path);
      const prefix = pattern.replace(/\/+$/, '');
      return path === prefix || path.startsWith(`${prefix}/`);
    },
  );
}

/**
 * The body parser goes on from the request stream's events, which run
 * outside the request's batch. Emitting them inside it keeps the handler's
 * queries and logs linked to the request.
 */
function keepInBatch(req: Request, telescope: Telescope, batch: Batch): void {
  const emit = req.emit.bind(req) as (...args: unknown[]) => boolean;
  req.emit = ((...args: unknown[]) =>
    telescope.run(batch, () => emit(...args))) as typeof req.emit;
}

/**
 * The first middleware: starts the request's batch, keeps the body the app
 * sends, and records the request when the response ends.
 */
export function watchRequests(
  telescope: Telescope,
  options: RequestWatcherOptions,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!telescope.isEnabled) return next();
    if (isIgnoredPath(req.path, options)) {
      // Nothing an ignored request does is recorded: not its queries or logs
      // either, such as a health check's or Telescope's own sign-in check.
      const muted = telescope.mutedBatch();
      keepInBatch(req, telescope, muted);
      return telescope.run(muted, next);
    }
    const batch = telescope.startBatch();
    const startedAt = new Date();
    const started = process.hrtime.bigint();
    let body: unknown;
    keepInBatch(req, telescope, batch);

    const json = res.json.bind(res);
    res.json = (value: unknown) => {
      body = value;
      return json(value);
    };
    const send = res.send.bind(res);
    res.send = (value: unknown) => {
      if (body === undefined) body = value;
      return send(value);
    };

    const end = () => {
      const durationMs = round(Number(process.hrtime.bigint() - started) / 1e6);
      const actor = safely(() => actorOf(req, options.actorOf));
      const area = safely(() => options.areaOf?.(req)) ?? null;
      const platform = header(req, options.clientHeaders.platform);
      const redactor = telescope.redactor;
      telescope.closeBatch(batch, {
        type: 'request',
        summary: `${req.method} ${req.originalUrl}`,
        startedAt,
        meta: {
          status: res.statusCode,
          durationMs,
          method: req.method,
          area,
          platform,
          actorType: actor?.type ?? null,
          actorId: actor ? String(actor.id) : null,
        },
        content: {
          method: req.method,
          uri: req.originalUrl,
          route: routeOf(req),
          status: res.statusCode,
          durationMs,
          area,
          client: platform
            ? { platform, version: header(req, options.clientHeaders.version) }
            : null,
          ip: req.ip ?? null,
          actor: actor
            ? {
                type: actor.type,
                id: String(actor.id),
                label: actor.label ?? null,
              }
            : null,
          headers: redactor.redactHeaders(req.headers),
          payload: redactor.redactLimited(req.body ?? null),
          files: filesOf(req),
          response: redactor.redactLimited(parsed(body)),
          responseHeaders: redactor.redactHeaders(res.getHeaders()),
          aborted: !res.writableFinished,
        },
      });
    };
    res.once('finish', end);
    res.once('close', end);
    telescope.run(batch, next);
  };
}

function safely<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** `req.user`, as Passport and most auth guards leave it. */
function actorOf(
  req: Request,
  custom: TelescopeOptions['actorOf'],
): TelescopeActor | null {
  if (custom) return custom(req) ?? null;
  const user = (req as { user?: Record<string, unknown> }).user;
  if (!user || typeof user !== 'object') return null;
  const id = user.id ?? user.sub ?? user._id;
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  const label = [user.email, user.username, user.name].find(
    (value): value is string => typeof value === 'string',
  );
  return {
    type: typeof user.type === 'string' ? user.type : 'user',
    id,
    label: label ?? null,
  };
}

function header(req: Request, names: string[]): string | null {
  for (const name of names) {
    const value = req.headers[name.toLowerCase()];
    const text = Array.isArray(value) ? value[0] : value;
    if (text) return text.slice(0, 50);
  }
  return null;
}

const routeOf = (req: Request): string | null => {
  const route = (req as { route?: { path?: unknown } }).route;
  if (typeof route?.path !== 'string') return null;
  return `${req.baseUrl}${route.path}`;
};

function filesOf(req: Request) {
  const { file, files: many } = req as Uploads;
  const files = [
    ...(file ? [file] : []),
    ...(Array.isArray(many) ? many : Object.values(many ?? {}).flat()),
  ];
  if (!files.length) return null;
  return files.map((item) => ({
    field: item.fieldname ?? null,
    name: item.originalname ?? null,
    type: item.mimetype ?? null,
    size: item.size ?? null,
  }));
}

/** A JSON body sent as text is shown as JSON. */
function parsed(body: unknown): unknown {
  if (Buffer.isBuffer(body)) return `[${body.length} bytes]`;
  if (typeof body !== 'string') return body ?? null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}
