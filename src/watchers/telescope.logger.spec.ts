import type { LoggerService } from '@nestjs/common';
import { Telescope } from '../core/telescope';
import { TelescopeLogger } from './telescope.logger';

describe('TelescopeLogger', () => {
  let telescope: Telescope;
  let inner: jest.Mocked<Required<LoggerService>>;
  let logger: TelescopeLogger;

  const logs = (run: () => void) => {
    const batch = telescope.startBatch();
    telescope.run(batch, run);
    return batch.entries.map((entry) => [entry.summary, entry.content]);
  };

  beforeEach(() => {
    telescope = new Telescope();
    telescope.configure({ enabled: true });
    inner = {
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      fatal: jest.fn(),
      debug: jest.fn(),
      verbose: jest.fn(),
      setLogLevels: jest.fn(),
    };
    logger = new TelescopeLogger(inner, telescope);
  });

  it('records log and warn lines with their context, and passes them on', () => {
    expect(
      logs(() => {
        logger.log('Started', 'Bootstrap');
        logger.warn({ slow: true });
      }),
    ).toEqual([
      [
        'LOG [Bootstrap] Started',
        { level: 'log', context: 'Bootstrap', message: 'Started', stack: null },
      ],
      [
        'WARN { slow: true }',
        {
          level: 'warn',
          context: null,
          message: '{ slow: true }',
          stack: null,
        },
      ],
    ]);
    expect(inner.log).toHaveBeenCalledWith('Started', 'Bootstrap');
    expect(inner.warn).toHaveBeenCalledWith({ slow: true });
  });

  it('reads the stack and context of error lines, as Nest passes them', () => {
    const stack = 'Error: x\n    at main.ts:1:1';
    const error = new Error('boom');
    const entries = logs(() => {
      logger.error('Failed', stack, 'Payments');
      logger.error('Failed', stack);
      logger.error('Failed', 'Payments');
      logger.error(error);
      logger.fatal('Down');
    });
    expect(entries.map(([, content]) => content)).toEqual([
      { level: 'error', context: 'Payments', message: 'Failed', stack },
      { level: 'error', context: null, message: 'Failed', stack },
      { level: 'error', context: 'Payments', message: 'Failed', stack: null },
      { level: 'error', context: null, message: 'boom', stack: error.stack },
      { level: 'fatal', context: null, message: 'Down', stack: null },
    ]);
    expect(inner.fatal).toHaveBeenCalledWith('Down');
  });

  it("passes fatal to error when the inner logger has no fatal, and doesn't record debug lines", () => {
    const error = jest.fn();
    const plain: LoggerService = { log: jest.fn(), warn: jest.fn(), error };
    const quiet = new TelescopeLogger(plain, telescope);
    expect(
      logs(() => {
        quiet.fatal('Down');
        quiet.debug('d');
        quiet.verbose('v');
        quiet.setLogLevels(['log']);
      }),
    ).toHaveLength(1);
    expect(error).toHaveBeenCalledWith('Down');

    logger.debug('d', 'Ctx');
    logger.verbose('v');
    logger.setLogLevels(['error']);
    expect(inner.debug).toHaveBeenCalledWith('d', 'Ctx');
    expect(inner.verbose).toHaveBeenCalledWith('v');
    expect(inner.setLogLevels).toHaveBeenCalledWith(['error']);
  });

  it("uses Nest's console logger by default", () => {
    expect(() => new TelescopeLogger().debug('quiet')).not.toThrow();
  });
});
