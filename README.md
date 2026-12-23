# @basemmohamed97/nestjs-telescope

A debug assistant for NestJS, in the spirit of Laravel Telescope. It records what your app does: each request with its payload, response, timing and who made it, the database queries it ran, the HTTP calls it made, exceptions, logs, jobs, mail, SMS and notifications. You read it all on a page served by your app at `/telescope`.

- **Requests** with headers, payload, response, status, duration and the signed-in account. Copy any request as cURL.
- **Queries** (Prisma), linked to the request that ran them. Statements that run again and again in one request are flagged as possible N+1.
- **HTTP calls** your app makes with `fetch`, axios or `http`: method, URL, status, duration and error, linked to the request or job that made them. Nothing to wrap.
- **Exceptions**, grouped by kind, with the stack and the request that threw them.
- **Logs**, **jobs**, **mail**, **SMS** and **notifications**, each linked to the request or job run that caused it.
- **Filters and sorting**: status, method, duration, query count, account, area and platform; slowest first or most queries first.
- **Live mode**, dark theme, and secrets hidden before anything is stored: passwords, tokens, cookies, card numbers.

It is meant for development and QA servers. **It's off unless you switch it on.**

## Install

```bash
npm install @basemmohamed97/nestjs-telescope
```

Requires NestJS 10 or 11 on Express (`@nestjs/platform-express`) and Node 18 or later.

## Set up

**1. Import the module** in your root module:

```ts
import { TelescopeModule } from '@basemmohamed97/nestjs-telescope';

@Module({
  imports: [TelescopeModule.forRoot()],
})
export class AppModule {}
```

**2. Mount it** in `main.ts`, right after creating the app:

```ts
import { setupTelescope } from '@basemmohamed97/nestjs-telescope';

const app = await NestFactory.create(AppModule);
setupTelescope(app);
```

**3. Switch it on** in the environment of the servers that should record:

```bash
TELESCOPE_ENABLED=true
```

Open `http://localhost:3000/telescope/`. Without any sign-in set up, the page only opens from the machine the app runs on. See [Who can open it](#who-can-open-it).

Entries are kept in memory by default: the latest 5000, gone on restart. To keep them in your database, see [Storage](#storage).

## Record queries

Extend your Prisma client:

```ts
import { PrismaClient } from '@prisma/client';
import { telescopeQueries } from '@basemmohamed97/nestjs-telescope';

export const prisma = new PrismaClient().$extends(telescopeQueries());
```

If your `PrismaService` extends `PrismaClient`, return the extended client from a provider instead:

```ts
@Module({
  providers: [
    {
      provide: 'PRISMA',
      useFactory: () => new PrismaClient().$extends(telescopeQueries()),
    },
  ],
  exports: ['PRISMA'],
})
export class PrismaModule {}
```

Queries slower than `slowQueryMs` (100 ms by default) are marked slow.

## Record logs

```ts
import { TelescopeLogger } from '@basemmohamed97/nestjs-telescope';

const app = await NestFactory.create(AppModule, { bufferLogs: true });
app.useLogger(new TelescopeLogger()); // or new TelescopeLogger(yourLogger)
```

`log`, `warn`, `error` and `fatal` lines are recorded, and every line is still passed on to the console, or to the logger you give it.

## Record jobs

Wrap a scheduled method, and its queries, logs and mail are grouped under one job run:

```ts
import { RecordJob } from '@basemmohamed97/nestjs-telescope';

@Cron('0 * * * *')
@RecordJob('sessions:purge-expired')
async purgeExpired() { … }
```

Or call it directly: `await telescope.recordJob('reports:daily', () => this.sendReports())`. A failed run records the exception, and the error is still thrown.

## Record mail, SMS and notifications

Call these where your app sends them:

```ts
import { telescope } from '@basemmohamed97/nestjs-telescope';

telescope.recordMail({ to, subject, html, text, from, sender: 'smtp' });
telescope.recordMail({ to, subject, error }); // when sending failed
telescope.recordSms({ to: '+201000000000', text, sender: 'twilio' });
telescope.recordNotification({
  to: `user #${user.id}`,
  type: 'order.shipped',
  channel: 'push',
  data,
});
```

## HTTP calls

Calls your app makes are recorded without any setup: global `fetch`, and `http` or `https` requests, which axios, got and most SDKs use underneath. Telescope listens on Node's diagnostics channels, so no client is wrapped or patched. Each call shows its method, URL, status, duration, request and response headers, and the error when it got no response (refused, timed out, DNS failure). It is linked to the request or job that made it.

- A call is recorded when its response headers arrive, so its duration is the time to the response. A call that fails before that is recorded with why.
- The `Authorization` header, API-key headers and secret query values such as `?token=` or `?api_key=` are hidden, with the same rules as request bodies. Bodies aren't recorded.
- Calls from this machine to the app's own port, such as your e2e tests calling the app, are recorded as requests only.
- Leave noisy hosts out with `ignoreHosts: ['metrics.internal', /\/health$/]`, or turn it off with `recordHttpClient: false`.
- HTTP/2 calls aren't published by Node, so they aren't recorded. firebase-admin's push messages are one example.

## Exceptions

Errors that turn into a 500 are recorded on their own: anything that isn't an `HttpException`, and `HttpException`s of 500 and up. Expected errors such as 404 and 422 are visible on their request. Record any other error with `telescope.recordException(error)`. The same error object is recorded once, so recording it in your own exception filter too doesn't make a second entry.

If your exception filter turns some errors into 4xx answers (a database "not found" into a 404, for example), let the filter decide: pass `recordExceptions: false` and call `telescope.recordException(error)` in the filter for the ones that become a 500. The filter also sees errors thrown by guards and middleware, which the interceptor doesn't.

## Who can open it

Set up one way or both. Either one lets a visitor in.

**A username and password.** Set them in the environment, or pass `basicAuth: { username, password }`:

```bash
TELESCOPE_USERNAME=dev
TELESCOPE_PASSWORD=a-long-random-password
```

The page shows a **Sign in** button, and the browser asks for them.

**Your own check.** Give `authorize` a function that gets the request and answers `true` to let it in, for example for admins with a permission:

```ts
TelescopeModule.forRootAsync({
  imports: [AuthModule],
  inject: [AuthService],
  useFactory: (auth: AuthService) => ({
    authorize: async (req) => {
      const admin = await auth.adminFromBearer(req.headers.authorization);
      return admin?.permissions.includes('telescope.view') ?? false;
    },
  }),
});
```

The page sends `Authorization: Bearer <token>`. To open Telescope from your own admin panel without signing in again, link to it with the session token after `#`. That part of the address never reaches a server, and the page removes it at once:

```
https://api.example.com/telescope/#token=<the admin's token>
```

**Neither set up:** only requests from the same machine, with no proxy headers, may open it.

## Storage

The default `MemoryStorage` keeps the latest 5000 entries in the app's memory. Pass `new MemoryStorage(20000)` to keep more.

To keep entries in your database with Prisma, copy the model from [`prisma/telescope.prisma`](prisma/telescope.prisma) into your `schema.prisma`, create a migration, and pass the client:

```bash
npx prisma migrate dev --name telescope
```

```ts
import { PrismaStorage } from '@basemmohamed97/nestjs-telescope';

TelescopeModule.forRootAsync({
  inject: [PrismaService],
  useFactory: (prisma: PrismaService) => ({
    storage: new PrismaStorage(prisma),
  }),
});
```

The model uses no database-specific types, so it works on PostgreSQL, MySQL, SQL Server, SQLite and CockroachDB. Entries older than `pruneHours` (48 by default) are deleted every hour.

For another database, implement the `TelescopeStorage` interface.

## Options

| Option             | Default                                        | What it does                                                                                        |
| ------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `enabled`          | `TELESCOPE_ENABLED === 'true'`                 | Records and serves the page only when true.                                                         |
| `path`             | `telescope`                                    | Where the page is served. It sits outside your global prefix.                                       |
| `storage`          | `new MemoryStorage()`                          | Where entries are kept.                                                                             |
| `basicAuth`        | `TELESCOPE_USERNAME` and `TELESCOPE_PASSWORD`  | `{ username, password }`, or `false` to turn it off.                                                |
| `authorize`        | none                                           | `(req) => boolean \| Promise<boolean>`: your own check.                                             |
| `recordExceptions` | `true`                                         | Records errors that become a 500. `false` to record them from your own exception filter instead.    |
| `recordHttpClient` | `true`                                         | Records the HTTP calls your app makes. `false` to turn it off.                                      |
| `ignoreHosts`      | none                                           | Hosts not to record calls to: a host name, `host:port`, or a regular expression tested on the URL.  |
| `pruneHours`       | `48`                                           | How long entries are kept.                                                                          |
| `slowQueryMs`      | `100`                                          | Queries at least this slow are marked slow.                                                         |
| `appName`          | none                                           | Shown in the page's title.                                                                          |
| `backLink`         | none                                           | `{ url, label }`: a link back to your admin panel, in the top bar.                                  |
| `ignorePaths`      | none                                           | Paths (prefixes) or regular expressions not to record, such as `['/health', /^\/docs/]`.            |
| `hiddenKeys`       | none                                           | More body and query keys to hide, on top of passwords, tokens, secrets, card numbers and so on.     |
| `hiddenHeaders`    | none                                           | More headers to hide, on top of `authorization`, `cookie`, `x-api-key` and any named like a secret. |
| `actorOf`          | `req.user`                                     | `(req) => ({ type, id, label })`: who made the request.                                             |
| `areaOf`           | none                                           | `(req) => string`: which part of the app a request belongs to, such as `admin` or `mobile`.         |
| `clientHeaders`    | `x-app-platform`/`x-platform`, `x-app-version` | Headers naming the client platform and version, for mobile apps.                                    |

By default the account comes from `req.user`, as Passport and most auth guards leave it: its `id`, `sub` or `_id`, its `type` if it has one, and its email or name as the label.

## How it works

- `setupTelescope` adds one middleware before all others. It times each request and keeps the response body. Everything recorded while the request runs is linked to it through `AsyncLocalStorage`. Nothing a request to an ignored path runs is recorded, not even its queries and logs: a health check's `SELECT 1`, or the queries your `authorize` check runs, stay out.
- HTTP calls are seen through Node's `diagnostics_channel` (`undici:request:*` for `fetch`, `http.client.*` for `http`). The call is linked to the batch that was running when it started, even when its response arrives on a connection another request opened.
- Entries are written in batches after the response is sent, so recording doesn't slow your responses. A failed write never fails a request: it is reported on stderr at most once a minute.
- The page and its API are plain Express handlers. Your global prefix, pipes, interceptors and response wrappers don't apply to them.
- Every recorded value is shown as text, never as HTML. Mail HTML is shown in a sandboxed frame with scripts off.

## Security

Telescope records request bodies and responses. Keep it for development, QA and staging, not production, and always protect it with a password or your own check on a shared server. Secrets are hidden by key name before anything is stored; add your own with `hiddenKeys` and `hiddenHeaders`.

## License

MIT
