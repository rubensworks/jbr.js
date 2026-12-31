import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import * as Path from 'node:path';
import { performance } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import * as fs from 'fs-extra';
import type { ITaskContext } from '../task/ITaskContext';

/**
 * Options for generating HDT files.
 */
export interface IHdtConverterOptions {
  /**
   * The number of threads that read the dataset.
   * Defaults to the number of CPU cores, at most 8.
   */
  threads?: number;
  /**
   * The approximate maximum memory for collecting triples, such as 512M or 4G,
   * beyond which they are written to temporary files and merged.
   * If needed, the Node.js heap of the conversion is raised to twice this size.
   * Defaults to half of the default Node.js heap size.
   */
  memoryBudget?: string;
  /**
   * The name of the dataset file in the generated directory, which may be compressed with gzip,
   * such as dataset.nt.gz. Defaults to dataset.nt.
   */
  dataset?: string;
}

/**
 * A utility to generate HDT files with hdt-js.
 */
export class HdtConverter {
  /**
   * @deprecated HDT files are generated with hdt-js instead of this Docker image.
   */
  public static readonly DOCKER_IMAGE_HDT = `rdfhdt/hdt-cpp:v1.3.3`;
  private static readonly HDT_FILES = [ 'dataset.hdt.index.v1-1', 'dataset.hdt.counts', 'dataset.hdt' ];
  /**
   * The minimum ratio of the Node.js heap to the memory budget, which hdt-js also uses for its default budget.
   */
  public static readonly HEAP_TO_MEMORY_BUDGET = 2;
  private static readonly SIZE = /^(\d+(?:\.\d+)?)([KMGT]?)i?B?$/iu;
  private static readonly SIZE_UNITS: Record<string, number> = {
    '': 1,
    K: 2 ** 10,
    M: 2 ** 20,
    G: 2 ** 30,
    T: 2 ** 40,
  };

  private childProcess?: ChildProcess;

  public constructor(
    public readonly context: ITaskContext,
    public readonly forceOverwriteGenerated: boolean,
    public readonly scope: string,
    public readonly options: IHdtConverterOptions = {},
  ) {
    HdtConverter.validateOptions(options);
  }

  /**
   * Throw an error if the given options are invalid.
   * @param options HDT conversion options.
   */
  public static validateOptions(options: IHdtConverterOptions): void {
    if (options.threads !== undefined && (!Number.isInteger(options.threads) || options.threads < 1)) {
      throw new Error(`Invalid HDT threads ${options.threads}, must be a positive integer`);
    }
    if (options.memoryBudget !== undefined) {
      HdtConverter.parseSize(options.memoryBudget);
    }
  }

  /**
   * Parse a number of bytes, such as 512M or 4G.
   * @param size A size string.
   */
  public static parseSize(size: string): number {
    const match = HdtConverter.SIZE.exec(size);
    const bytes = match ? Math.round(Number(match[1]) * HdtConverter.SIZE_UNITS[match[2].toUpperCase()]) : 0;
    if (bytes <= 0) {
      throw new Error(`Invalid HDT memory budget '${size}', must be a positive number of bytes, such as 512M or 4G`);
    }
    return bytes;
  }

  public async generate(): Promise<void> {
    const generated = this.context.experimentPaths.generated;
    this.context.logger.info(`Converting ${this.scope} dataset to HDT`);

    if (!this.forceOverwriteGenerated && await fs.pathExists(Path.join(generated, 'dataset.hdt'))) {
      this.context.logger.info(`  Skipped`);
      return;
    }

    const logs = Path.join(this.context.experimentPaths.output, 'logs');
    await fs.ensureDir(logs);

    // Write into a temporary directory, so that an interrupted conversion leaves no partial HDT files behind
    const temporaryDirectory = await fs.mkdtemp(Path.join(generated, '.hdt-'));
    const cleanup = async(): Promise<void> => {
      this.childProcess?.kill();
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    };
    this.context.cleanupHandlers.push(cleanup);
    try {
      const temporaryHdt = Path.join(temporaryDirectory, 'dataset.hdt');
      const memoryBudgetArgs = this.options.memoryBudget ? [ '--memory-budget', this.options.memoryBudget ] : [];
      let start = performance.now();
      await this.runHdtJs([
        'create',
        Path.join(generated, this.options.dataset ?? 'dataset.nt'),
        '-o',
        temporaryHdt,
        ...this.options.threads ? [ '--threads', String(this.options.threads) ] : [],
        ...memoryBudgetArgs,
      ], temporaryDirectory, Path.join(logs, `${this.scope}-hdt.txt`));
      this.context.logger.info(`  Created the HDT file in ${HdtConverter.secondsSince(start)} s`);
      start = performance.now();
      await this.runHdtJs(
        [ 'index', temporaryHdt, ...memoryBudgetArgs ],
        temporaryDirectory,
        Path.join(logs, `${this.scope}-hdt-index.txt`),
      );
      this.context.logger.info(`  Created its index and counts file in ${HdtConverter.secondsSince(start)} s`);

      // Remove the old HDT file first and move the new one last, so that an interrupted move causes a regeneration
      await fs.rm(Path.join(generated, 'dataset.hdt'), { force: true });
      for (const file of HdtConverter.HDT_FILES) {
        await fs.move(Path.join(temporaryDirectory, file), Path.join(generated, file), { overwrite: true });
      }
    } finally {
      this.context.cleanupHandlers.splice(this.context.cleanupHandlers.indexOf(cleanup), 1);
      await cleanup();
    }
  }

  /**
   * The seconds since a time of performance.now(), with one decimal.
   * @param start A time of performance.now().
   */
  public static secondsSince(start: number): string {
    return ((performance.now() - start) / 1_000).toFixed(1);
  }

  /**
   * Run an hdt-js command in a child process.
   * @param args The hdt-js command and its arguments.
   * @param temporaryDirectory The directory for temporary files.
   * @param logFilePath The file to write the output of the process to.
   */
  public async runHdtJs(args: string[], temporaryDirectory: string, logFilePath: string): Promise<void> {
    // Only raise the heap, as lowering it below the default can make hdt-js run out of memory
    const heapSize = this.options.memoryBudget ?
      HdtConverter.HEAP_TO_MEMORY_BUDGET * HdtConverter.parseSize(this.options.memoryBudget) :
      0;
    const nodeArgs = heapSize > getHeapStatistics().heap_size_limit ?
        [ `--max-old-space-size=${Math.ceil(heapSize / 2 ** 20)}` ] :
        [];
    const childProcess = spawn(process.execPath, [ ...nodeArgs, require.resolve('hdt-js/bin/hdt-js.js'), ...args ], {
      env: { ...process.env, TMPDIR: temporaryDirectory, TMP: temporaryDirectory, TEMP: temporaryDirectory },
      stdio: [ 'ignore', 'pipe', 'pipe' ],
    });
    this.childProcess = childProcess;
    const log = fs.createWriteStream(logFilePath);
    childProcess.stdout.pipe(log, { end: false });
    childProcess.stderr.pipe(log, { end: false });

    let exit: { code: number | null; signal: NodeJS.Signals | null };
    try {
      exit = await new Promise((resolve, reject) => {
        childProcess.on('error', reject);
        childProcess.on('close', (code, signal) => resolve({ code, signal }));
      });
    } finally {
      await new Promise(resolve => log.end(resolve));
    }
    if (exit.code !== 0) {
      throw new Error(`HDT conversion with 'hdt-js ${args[0]}' failed with ${exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`}, see ${logFilePath}`);
    }
  }
}
