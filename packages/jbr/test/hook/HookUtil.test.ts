import type { ProcessHandler } from '../../lib/experiment/ProcessHandler';
import type { Hook } from '../../lib/hook/Hook';
import { startHooks } from '../../lib/hook/HookUtil';
import type { ITaskContext } from '../../lib/task/ITaskContext';
import { HttpAvailabilityLatch } from '../../lib/util/HttpAvailabilityLatch';

describe('startHooks', () => {
  let order: string[];
  let context: ITaskContext;
  let latch: HttpAvailabilityLatch;
  let availability: Record<string, () => void>;

  function createHook(name: string): Hook {
    return {
      prepare: jest.fn(),
      start: jest.fn(async() => {
        order.push(`start ${name}`);
        return <ProcessHandler> <any> {
          close: jest.fn(async() => {
            order.push(`close ${name}`);
          }),
          addTerminationHandler: jest.fn(),
          removeTerminationHandler: jest.fn(),
        };
      }),
      clean: jest.fn(),
    };
  }

  beforeEach(() => {
    order = [];
    availability = {};
    context = <any> { cleanupHandlers: []};
    latch = new HttpAvailabilityLatch();
    jest.spyOn(latch, 'sleepUntilAvailable').mockImplementation(async(_context, url) => {
      order.push(`wait ${url}`);
    });
  });

  it('starts hooks one by one, waits for their availability URLs, and closes them in reverse order', async() => {
    const started = await startHooks(context, [
      { hook: createHook('A'), availabilityUrl: 'http://a/' },
      { hook: createHook('B') },
      { hook: createHook('C'), availabilityUrl: 'http://c/' },
    ], latch);
    expect(order).toEqual([ 'start A', 'wait http://a/', 'start B', 'start C', 'wait http://c/' ]);
    expect(started.processHandlers).toHaveLength(3);
    expect(context.cleanupHandlers).toHaveLength(3);

    order = [];
    await started.close();
    expect(order).toEqual([ 'close C', 'close B', 'close A' ]);
  });

  it('starts the next hook while others are not available yet, up to the concurrency', async() => {
    jest.spyOn(latch, 'sleepUntilAvailable').mockImplementation(async(_context, url) => {
      order.push(`wait ${url}`);
      await new Promise<void>((resolve) => {
        availability[url] = resolve;
      });
      order.push(`available ${url}`);
    });
    const promise = startHooks(context, [
      { hook: createHook('A'), availabilityUrl: 'http://a/' },
      { hook: createHook('B'), availabilityUrl: 'http://b/' },
      { hook: createHook('C'), availabilityUrl: 'http://c/' },
    ], latch, 2);
    await new Promise(setImmediate);
    expect(order).toEqual([ 'start A', 'start B', 'wait http://a/', 'wait http://b/' ]);

    availability['http://b/']();
    await new Promise(setImmediate);
    expect(order.slice(4)).toEqual([ 'available http://b/', 'start C', 'wait http://c/' ]);

    availability['http://a/']();
    availability['http://c/']();
    const started = await promise;

    order = [];
    await started.close();
    expect(order).toEqual([ 'close C', 'close B', 'close A' ]);
  });

  it('does not start the remaining hooks after a hook fails to start', async() => {
    jest.spyOn(latch, 'sleepUntilAvailable').mockImplementation(async(_context, url) => {
      await new Promise<void>((resolve) => {
        availability[url] = resolve;
      });
    });
    const failing = createHook('B');
    jest.mocked(failing.start).mockRejectedValue(new Error('start failed'));
    await expect(startHooks(context, [
      { hook: createHook('A'), availabilityUrl: 'http://a/' },
      { hook: failing },
      { hook: createHook('C') },
    ], latch, 2)).rejects.toThrow('start failed');

    availability['http://a/']();
    await new Promise(setImmediate);
    expect(order).toEqual([ 'start A' ]);
  });
});
