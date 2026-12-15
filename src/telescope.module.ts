import {
  Global,
  Module,
  type DynamicModule,
  type InjectionToken,
  type ModuleMetadata,
  type OptionalFactoryDependency,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TELESCOPE_OPTIONS, type TelescopeOptions } from './options';
import { resolveOptions } from './resolve-options';
import { TelescopeService } from './telescope.service';
import { TelescopeExceptionInterceptor } from './watchers/exception.interceptor';

export interface TelescopeAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: (InjectionToken | OptionalFactoryDependency)[];
  useFactory: (
    ...args: any[] // whatever `inject` lists
  ) => TelescopeOptions | Promise<TelescopeOptions>;
}

/**
 * Telescope for a Nest app. Import it once in your root module, then call
 * `setupTelescope(app)` in main.ts.
 */
@Global()
@Module({})
export class TelescopeModule {
  static forRoot(options: TelescopeOptions = {}): DynamicModule {
    return TelescopeModule.with({
      provide: TELESCOPE_OPTIONS,
      useValue: resolveOptions(options),
    });
  }

  /** For options that need other providers, such as your PrismaService. */
  static forRootAsync(options: TelescopeAsyncOptions): DynamicModule {
    return {
      ...TelescopeModule.with({
        provide: TELESCOPE_OPTIONS,
        inject: options.inject ?? [],
        useFactory: async (...args: unknown[]) =>
          resolveOptions(await options.useFactory(...args)),
      }),
      imports: options.imports ?? [],
    };
  }

  private static with(
    optionsProvider: DynamicModule['providers'] extends (infer P)[] | undefined
      ? P
      : never,
  ): DynamicModule {
    return {
      module: TelescopeModule,
      global: true,
      providers: [
        optionsProvider,
        TelescopeService,
        { provide: APP_INTERCEPTOR, useClass: TelescopeExceptionInterceptor },
      ],
      exports: [TelescopeService],
    };
  }
}
