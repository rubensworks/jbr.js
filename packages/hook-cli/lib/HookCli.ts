import { spawn } from 'node:child_process';
import fs from 'node:fs';
import Path from 'node:path';
import { createInterface } from 'node:readline';
import type { ITaskContext, ProcessHandler, Hook, IHookStartOptions, ICleanTargets } from 'jbr';
import { CliProcessHandler } from 'jbr';

// The number of last lines of stderr to include in the error of a failed prepare command
const STDERR_LINES_IN_ERROR = 20;

/**
 * A hook instance for a CLI-based hook.
 */
export class HookCli implements Hook {
  public readonly entrypoint: string[];
  public readonly statsFilePath?: string;
  public readonly logName?: string;
  public readonly prepareEntrypoint?: string[];

  /**
   * @param entrypoint - The command parts to execute.
   * @param statsFilePath - An optional path to a CSV file in which the stats of the process will be written.
   * @param logName - An optional name to include in the names of the log files, to distinguish multiple CLI hooks.
   * @param prepareEntrypoint - The optional command parts to execute when preparing the experiment.
   */
  public constructor(
    entrypoint: string[],
    statsFilePath?: string,
    logName?: string,
    prepareEntrypoint?: string[],
  ) {
    this.entrypoint = entrypoint;
    this.statsFilePath = statsFilePath;
    this.logName = logName;
    this.prepareEntrypoint = prepareEntrypoint;
  }

  public async prepare(context: ITaskContext, _forceOverwriteGenerated: boolean): Promise<void> {
    if (!this.prepareEntrypoint) {
      return;
    }
    const [ base, ...args ] = this.prepareEntrypoint;
    context.logger.info(`Running the prepare command of a CLI hook: ${this.prepareEntrypoint.join(' ')}`);
    const childProcess = spawn(base, args);

    // Log the output, and keep the last lines of stderr for the error message
    const stderrLines: string[] = [];
    createInterface({ input: childProcess.stdout }).on('line', line => context.logger.verbose(line));
    createInterface({ input: childProcess.stderr }).on('line', (line) => {
      context.logger.verbose(line);
      stderrLines.push(line);
      if (stderrLines.length > STDERR_LINES_IN_ERROR) {
        stderrLines.shift();
      }
    });

    await new Promise<void>((resolve, reject) => {
      childProcess.on('error', reject);
      childProcess.on('close', (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`The prepare command of a CLI hook (${this.prepareEntrypoint!.join(' ')}) exited with ${
            signal ? `signal ${signal}` : `code ${code}`}${stderrLines.length > 0 ? `:\n${stderrLines.join('\n')}` : ''}`));
        }
      });
    });
  }

  public async start(context: ITaskContext, _options?: IHookStartOptions): Promise<ProcessHandler> {
    const [ base, ...args ] = this.entrypoint;
    // Run in a separate process group (not supported on Windows), so that wrappers such as npx can be stopped with
    // all their descendants.
    const processGroup = process.platform !== 'win32';
    const childProcess = spawn(base, args, { detached: processGroup });
    const prefix = this.logName ? `cli-${this.logName}` : 'cli';
    childProcess.stdout.pipe(fs.createWriteStream(Path
      .join(context.experimentPaths.output, 'logs', `${prefix}-stdout.txt`), 'utf8'));
    childProcess.stderr.pipe(fs.createWriteStream(Path
      .join(context.experimentPaths.output, 'logs', `${prefix}-stderr.txt`), 'utf8'));
    return new CliProcessHandler(childProcess, this.statsFilePath, processGroup);
  }

  public async clean(_context: ITaskContext, _cleanTargets: ICleanTargets): Promise<void> {
    // Nothing to clean
  }
}
