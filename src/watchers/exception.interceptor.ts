import {
  HttpException,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, throwError, type Observable } from 'rxjs';
import { telescope } from '../core/telescope';

/**
 * Records the errors a handler throws that become a 500: anything that is
 * not an HttpException, and HttpExceptions of 500 and up. Expected errors
 * (404, 422, …) are already visible on their request. The error is thrown on
 * unchanged, so your exception filters still answer as before.
 */
@Injectable()
export class TelescopeExceptionInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (isServerError(error)) telescope.recordException(error);
        return throwError(() => error);
      }),
    );
  }
}

export function isServerError(error: unknown): boolean {
  return !(error instanceof HttpException) || error.getStatus() >= 500;
}
