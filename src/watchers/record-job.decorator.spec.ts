import 'reflect-metadata';
import { telescope } from '../core/telescope';
import { RecordJob } from './record-job.decorator';

const MARK =
  (value: string): MethodDecorator =>
  (_target, _key, descriptor) => {
    Reflect.defineMetadata('mark', value, descriptor.value as object);
  };

class Jobs {
  calls = 0;

  @RecordJob('cleanup:sessions')
  @MARK('cron')
  cleanup(by: number) {
    this.calls += by;
    return this.calls;
  }

  @RecordJob()
  unnamed() {
    return 'done';
  }
}

describe('@RecordJob', () => {
  afterEach(() => jest.restoreAllMocks());

  it('runs the method as a named job, with its arguments and this', async () => {
    const spy = jest.spyOn(telescope, 'recordJob');
    const jobs = new Jobs();
    await expect(jobs.cleanup(2)).resolves.toBe(2);
    expect(jobs.calls).toBe(2);
    expect(spy).toHaveBeenCalledWith('cleanup:sessions', expect.any(Function));
    await expect(jobs.unnamed()).resolves.toBe('done');
    expect(spy).toHaveBeenLastCalledWith('Jobs.unnamed', expect.any(Function));
  });

  it('keeps the metadata of the decorators under it, such as @Cron', () => {
    const method = Object.getOwnPropertyDescriptor(Jobs.prototype, 'cleanup')!
      .value as object;
    expect(Reflect.getMetadata('mark', method)).toBe('cron');
  });
});
