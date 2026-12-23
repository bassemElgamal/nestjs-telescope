import type { Request } from 'express';
import type { TelescopeStorage } from './storage/storage';

/** Who made a request, as the list shows and filters it. */
export interface TelescopeActor {
  /** Such as `user` or `admin`. */
  type: string;
  id: string | number;
  /** A name or email to show instead of `type #id`. */
  label?: string | null;
}

export interface TelescopeOptions {
  /**
   * Turns Telescope on. Off, it records nothing and its page and API answer
   * 404. Default: `TELESCOPE_ENABLED === 'true'`.
   */
  enabled?: boolean;
  /** Where the page is served, without slashes. Default `telescope`. */
  path?: string;
  /**
   * Where entries are kept. Default: in memory (the last 5000 entries, lost
   * on restart). For a database, use `new PrismaStorage(prisma)`.
   */
  storage?: TelescopeStorage;

  /**
   * Who may open Telescope: return true to let the request in. It gets the
   * raw Express request, before your guards run, so read and check the
   * session or token yourself. Bearer tokens the page sends come from your
   * app handing over its session (`/telescope/#token=…`) or from the token
   * box on the sign-in screen.
   */
  authorize?: (req: Request) => boolean | Promise<boolean>;
  /**
   * A username and password for the browser's sign-in prompt. Default:
   * `TELESCOPE_USERNAME` and `TELESCOPE_PASSWORD`, when both are set.
   * With both this and `authorize`, either one lets a request in.
   * With neither, only requests from this machine (localhost) get in.
   */
  basicAuth?: { username: string; password: string } | false;

  /**
   * Records the errors your handlers throw that become a 500. Default true.
   * Set it to false when your own exception filter decides what is a server
   * error and calls `telescope.recordException(error)` itself, for example
   * because it turns some errors into 404s.
   */
  recordExceptions?: boolean;

  /**
   * Records the HTTP calls your app makes with `fetch`, `http` or `https`
   * (axios, got and most SDKs use these): method, URL, status, duration
   * and error, with secret headers and query values hidden. Default true.
   */
  recordHttpClient?: boolean;
  /**
   * Hosts whose calls are not recorded. A string matches the host name, or
   * the host and port; a RegExp is tested against the whole URL.
   */
  ignoreHosts?: (string | RegExp)[];

  /** Entries older than this are deleted every hour. Default 48. */
  pruneHours?: number;
  /** Queries from this many ms are marked slow. Default 100. */
  slowQueryMs?: number;

  /** Shown before "Telescope" in the page title, such as your app's name. */
  appName?: string;
  /** A link back to your app or dashboard, in the top bar. */
  backLink?: { url: string; label?: string };

  /** Paths not recorded, besides Telescope's own. */
  ignorePaths?: (string | RegExp)[];
  /** Body and query keys hidden, besides the default list. */
  hiddenKeys?: string[];
  /** Headers hidden, besides the default list. */
  hiddenHeaders?: string[];

  /**
   * A label for which part of your API a request hit, such as `admin` or
   * `mobile`, to filter on. Default: none.
   */
  areaOf?: (req: Request) => string | null | undefined;
  /**
   * Who made a request. Default: `req.user` when it has an `id`, as set by
   * Passport and most auth guards. Runs when the response ends, so guards
   * have already set it.
   */
  actorOf?: (req: Request) => TelescopeActor | null | undefined;
  /**
   * Headers that name the client platform and version, for mobile apps.
   * Default: `x-app-platform` or `x-platform`, and `x-app-version`.
   */
  clientHeaders?: { platform?: string[]; version?: string[] };
}

export interface ResolvedOptions extends Required<
  Pick<
    TelescopeOptions,
    | 'enabled'
    | 'path'
    | 'storage'
    | 'pruneHours'
    | 'slowQueryMs'
    | 'recordExceptions'
    | 'recordHttpClient'
  >
> {
  raw: TelescopeOptions;
  basicAuth: { username: string; password: string } | null;
  clientHeaders: { platform: string[]; version: string[] };
}

export const TELESCOPE_OPTIONS = Symbol('TELESCOPE_OPTIONS');
