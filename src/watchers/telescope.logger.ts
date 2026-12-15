import {
  ConsoleLogger,
  type LoggerService,
  type LogLevel,
} from '@nestjs/common';
import { inspect } from 'node:util';
import {
  telescope as defaultTelescope,
  type Telescope,
} from '../core/telescope';

type Level = Extract<LogLevel, 'log' | 'warn' | 'error' | 'fatal'>;

const looksLikeStack = (text: string) => /\n\s+at /.test(text);

/**
 * A Nest logger that records `log`, `warn`, `error` and `fatal` lines in
 * Telescope, linked to the request that logged them, and passes every line
 * on to another logger: Nest's console logger by default, or yours.
 *
 * ```ts
 * app.useLogger(new TelescopeLogger());            // console
 * app.useLogger(new TelescopeLogger(app.get(PinoLogger))); // your logger
 * ```
 */
export class TelescopeLogger implements LoggerService {
  constructor(
    private readonly inner: LoggerService = new ConsoleLogger(),
    private readonly recorder: Telescope = defaultTelescope,
  ) {}

  log(message: unknown, ...params: unknown[]): void {
    this.capture('log', message, params);
    this.inner.log(message, ...params);
  }

  warn(message: unknown, ...params: unknown[]): void {
    this.capture('warn', message, params);
    this.inner.warn(message, ...params);
  }

  error(message: unknown, ...params: unknown[]): void {
    this.capture('error', message, params);
    this.inner.error(message, ...params);
  }

  fatal(message: unknown, ...params: unknown[]): void {
    this.capture('fatal', message, params);
    if (this.inner.fatal) this.inner.fatal(message, ...params);
    else this.inner.error(message, ...params);
  }

  debug(message: unknown, ...params: unknown[]): void {
    this.inner.debug?.(message, ...params);
  }

  verbose(message: unknown, ...params: unknown[]): void {
    this.inner.verbose?.(message, ...params);
  }

  setLogLevels(levels: LogLevel[]): void {
    this.inner.setLogLevels?.(levels);
  }

  private capture(level: Level, message: unknown, params: unknown[]): void {
    const strings = params.filter((p): p is string => typeof p === 'string');
    let context: string | null = null;
    let stack: string | null = null;
    if (level === 'error' || level === 'fatal') {
      if (strings.length >= 2) [stack, context] = [strings[0], strings.at(-1)!];
      else if (strings.length === 1) {
        if (looksLikeStack(strings[0])) stack = strings[0];
        else context = strings[0];
      }
    } else if (strings.length) {
      context = strings.at(-1)!;
    }
    if (message instanceof Error) stack = stack ?? message.stack ?? null;
    const text =
      typeof message === 'string'
        ? message
        : message instanceof Error
          ? message.message
          : inspect(message);
    this.recorder.record(
      'log',
      `${level.toUpperCase()} ${context ? `[${context}] ` : ''}${text}`,
      { level, context, message: text, stack },
    );
  }
}
