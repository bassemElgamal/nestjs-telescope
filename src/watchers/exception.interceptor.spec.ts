import {
  BadRequestException,
  HttpException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { telescope } from '../core/telescope';
import {
  isServerError,
  TelescopeExceptionInterceptor,
} from './exception.interceptor';

describe('TelescopeExceptionInterceptor', () => {
  const interceptor = new TelescopeExceptionInterceptor();
  const context = {} as ExecutionContext;
  const handler = (error?: unknown): CallHandler => ({
    handle: () => (error ? throwError(() => error) : of('ok')),
  });

  let recordException: jest.SpyInstance;

  beforeEach(() => {
    recordException = jest
      .spyOn(telescope, 'recordException')
      .mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('passes results through', async () => {
    await expect(
      lastValueFrom(interceptor.intercept(context, handler())),
    ).resolves.toBe('ok');
    expect(recordException).not.toHaveBeenCalled();
  });

  it('records an error that becomes a 500, and throws it on', async () => {
    const error = new Error('db down');
    await expect(
      lastValueFrom(interceptor.intercept(context, handler(error))),
    ).rejects.toBe(error);
    expect(recordException).toHaveBeenCalledWith(error);
  });

  it("doesn't record expected HTTP errors", async () => {
    const error = new BadRequestException();
    await expect(
      lastValueFrom(interceptor.intercept(context, handler(error))),
    ).rejects.toBe(error);
    expect(recordException).not.toHaveBeenCalled();
  });

  it('knows which errors are server errors', () => {
    expect(isServerError(new Error('x'))).toBe(true);
    expect(isServerError('text')).toBe(true);
    expect(isServerError(new HttpException('x', 503))).toBe(true);
    expect(isServerError(new HttpException('x', 404))).toBe(false);
  });
});
