import type { ProcessHandler } from '../experiment/ProcessHandler';
import { secureProcessHandler } from '../experiment/ProcessHandlerUtil';
import type { ITaskContext } from '../task/ITaskContext';
import type { HttpAvailabilityLatch } from '../util/HttpAvailabilityLatch';
import type { Hook } from './Hook';

/**
 * A hook to start, with an optional URL that responds once the hook is ready.
 */
export interface IHookToStart {
  hook: Hook;
  availabilityUrl?: string;
}

/**
 * Hooks that were started.
 */
export interface IStartedHooks {
  /**
   * The process handlers, in the order of the hooks.
   */
  processHandlers: ProcessHandler[];
  /**
   * Close the processes safely, in reverse order of the hooks.
   */
  close: () => Promise<void>;
}

/**
 * Start hooks in order, where a hook with an availability URL only counts as started once that URL responds.
 * The concurrency limits how many hooks are starting at the same time,
 * as starting many at once can be slower if they all load data.
 * @param context The task context.
 * @param hooks The hooks to start.
 * @param httpAvailabilityLatch A latch to wait for availability URLs.
 * @param concurrency The maximum number of hooks that are starting at the same time.
 */
export async function startHooks(
  context: ITaskContext,
  hooks: IHookToStart[],
  httpAvailabilityLatch: HttpAvailabilityLatch,
  concurrency = 1,
): Promise<IStartedHooks> {
  const processHandlers: ProcessHandler[] = [];
  const closeProcesses: (() => Promise<void>)[] = [];
  let next = 0;
  async function startRemaining(): Promise<void> {
    while (next < hooks.length) {
      const i = next++;
      try {
        const processHandler = await hooks[i].hook.start(context);
        processHandlers[i] = processHandler;
        closeProcesses[i] = secureProcessHandler(processHandler, context);
        if (hooks[i].availabilityUrl) {
          await httpAvailabilityLatch.sleepUntilAvailable(context, hooks[i].availabilityUrl!);
        }
      } catch (error: unknown) {
        // Do not start the remaining hooks.
        next = hooks.length;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, startRemaining));
  return {
    processHandlers,
    async close() {
      for (const closeProcess of [ ...closeProcesses ].reverse()) {
        await closeProcess();
      }
    },
  };
}
