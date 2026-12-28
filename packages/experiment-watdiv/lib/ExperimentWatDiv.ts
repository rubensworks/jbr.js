import * as Path from 'node:path';
import * as fs from 'fs-extra';
import { HdtConverter, HttpAvailabilityLatch, secureProcessHandler } from 'jbr';
import type { Experiment, IHdtConverterOptions, Hook, ICleanTargets, ITaskContext, IRunTaskContext } from 'jbr';
import type { IResultSerializer, RecordedTimestamps } from 'sparql-benchmark-runner';
import {
  SparqlBenchmarkRunner,
  QueryLoaderFile,
  ResultSerializerCsv,
  ResultSerializerRaw,
} from 'sparql-benchmark-runner';

/**
 * An experiment instance for WatDiv.
 */
export class ExperimentWatDiv implements Experiment {
  public static readonly RECORDED_TIMESTAMPS = [ 'all', 'first', 'none' ];
  public static readonly DOCKER_IMAGE_WATDIV = `comunica/watdiv@sha256:2fac67737d6dddd75ea023b90bba2a1c7432a00e233791a802e374e3d2a8ec3b`;
  public readonly httpAvailabilityLatch = new HttpAvailabilityLatch();
  public readonly datasetScale: number;
  public readonly queryCount: number;
  public readonly queryRecurrence: number;
  public readonly generateHdt: boolean;
  public readonly hdtOptions: IHdtConverterOptions;
  public readonly hookSparqlEndpoint: Hook;
  public readonly endpointUrl: string;
  public readonly endpointUrlExternal: string;
  public readonly queryRunnerReplication: number;
  public readonly queryRunnerWarmupRounds: number;
  public readonly queryRunnerRequestDelay: number;
  public readonly queryRunnerEndpointAvailabilityCheckTimeout: number;
  public readonly queryRunnerUrlParams: Record<string, any>;
  public readonly queryTimeoutFallback: number | undefined;
  public readonly queryRunnerRecordTimestamps: string;

  /**
   * @param datasetScale
   * @param queryCount
   * @param queryRecurrence
   * @param generateHdt
   * @param hookSparqlEndpoint
   * @param endpointUrl
   * @param endpointUrlExternal
   * @param queryRunnerReplication
   * @param queryRunnerWarmupRounds
   * @param queryRunnerRequestDelay
   * @param queryRunnerEndpointAvailabilityCheckTimeout
   * @param queryRunnerUrlParams - @range {json}
   * @param queryTimeoutFallback
   * @param queryRunnerRecordTimestamps - Result timestamps to record: 'all', 'first' or 'none'. Defaults to 'all'.
   * @param hdtThreads - The number of threads for generating the HDT file.
   * Defaults to the number of CPU cores, at most 8.
   * @param hdtMemoryBudget - The approximate maximum memory for generating the HDT file, such as 4G.
   * Defaults to half of the default Node.js heap size.
   */
  public constructor(
    datasetScale: number,
    queryCount: number,
    queryRecurrence: number,
    generateHdt: boolean,
    hookSparqlEndpoint: Hook,
    endpointUrl: string,
    endpointUrlExternal: string | undefined,
    queryRunnerReplication: number,
    queryRunnerWarmupRounds: number,
    queryRunnerRequestDelay: number,
    queryRunnerEndpointAvailabilityCheckTimeout: number,
    queryRunnerUrlParams: Record<string, any>,
    queryTimeoutFallback: number | undefined,
    queryRunnerRecordTimestamps?: string,
    hdtThreads?: number,
    hdtMemoryBudget?: string,
  ) {
    this.datasetScale = datasetScale;
    this.queryCount = queryCount;
    this.queryRecurrence = queryRecurrence;
    this.generateHdt = generateHdt;
    this.hookSparqlEndpoint = hookSparqlEndpoint;
    this.endpointUrl = endpointUrl;
    this.endpointUrlExternal = endpointUrlExternal ?? endpointUrl;
    this.queryRunnerReplication = queryRunnerReplication;
    this.queryRunnerWarmupRounds = queryRunnerWarmupRounds;
    this.queryRunnerRequestDelay = queryRunnerRequestDelay;
    this.queryRunnerEndpointAvailabilityCheckTimeout = queryRunnerEndpointAvailabilityCheckTimeout;
    this.queryRunnerUrlParams = queryRunnerUrlParams;
    this.queryTimeoutFallback = queryTimeoutFallback;
    this.queryRunnerRecordTimestamps = queryRunnerRecordTimestamps ?? 'all';
    if (!ExperimentWatDiv.RECORDED_TIMESTAMPS.includes(this.queryRunnerRecordTimestamps)) {
      throw new Error(`Invalid queryRunnerRecordTimestamps '${this.queryRunnerRecordTimestamps}', must be one of ${ExperimentWatDiv.RECORDED_TIMESTAMPS.join(', ')}`);
    }
    this.hdtOptions = { threads: hdtThreads, memoryBudget: hdtMemoryBudget };
    HdtConverter.validateOptions(this.hdtOptions);
  }

  public async prepare(context: ITaskContext, forceOverwriteGenerated: boolean): Promise<void> {
    // Prepare hook
    await this.hookSparqlEndpoint.prepare(context, forceOverwriteGenerated);

    // Ensure logs directory exists
    await fs.ensureDir(Path.join(context.experimentPaths.output, 'logs'));

    // Prepare dataset
    context.logger.info(`Generating WatDiv dataset and queries`);
    if (!forceOverwriteGenerated && await fs.pathExists(Path.join(context.experimentPaths.generated, 'dataset.nt'))) {
      context.logger.info(`  Skipped`);
    } else {
      await context.docker.imagePuller.pull({ repoTag: ExperimentWatDiv.DOCKER_IMAGE_WATDIV });
      await (await context.docker.containerCreator.start({
        imageName: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
        cmdArgs: [ '-s', String(this.datasetScale), '-q', String(this.queryCount), '-r', String(this.queryRecurrence) ],
        hostConfig: {
          Binds: [
            `${context.experimentPaths.generated}:/output`,
          ],
        },
        logFilePath: Path.join(context.experimentPaths.output, 'logs', 'watdiv-generation.txt'),
      // eslint-disable-next-line unicorn/require-array-join-separator -- not an array join
      })).join();
    }

    if (this.generateHdt) {
      await new HdtConverter(context, forceOverwriteGenerated, 'watdiv', this.hdtOptions).generate();
    }
  }

  public async run(context: IRunTaskContext): Promise<void> {
    // Setup SPARQL endpoint
    const startTime = performance.now();
    const endpointProcessHandler = await this.hookSparqlEndpoint.start(context);
    const closeProcess = secureProcessHandler(endpointProcessHandler, context);

    // Measure time it took to start the endpoint, before any warmup queries are sent
    await this.httpAvailabilityLatch.sleepUntilAvailable(context, this.endpointUrlExternal);
    await fs.writeFile(Path.join(context.experimentPaths.output, 'logs', 'load-time.csv'), `time\n${Math.round(performance.now() - startTime)}`, 'utf-8');

    // Determine query sets
    const queryLoader = new QueryLoaderFile({
      path: Path.join(context.experimentPaths.generated, 'queries'),
      extensions: [ '.txt' ],
    });
    let querySets = await queryLoader.loadQueries();
    if (context.filter) {
      const filterRegex = new RegExp(context.filter, 'u');
      querySets = Object.fromEntries(Object.entries(querySets)
        .filter(entry => filterRegex.test(entry[0])));
    }

    // Initiate SPARQL benchmark runner
    let stopEndpointStats: () => void;
    const results = await new SparqlBenchmarkRunner({
      endpoint: this.endpointUrl,
      endpointUpCheck: this.endpointUrlExternal,
      querySets,
      replication: this.queryRunnerReplication,
      warmup: this.queryRunnerWarmupRounds,
      requestDelay: this.queryRunnerRequestDelay,
      availabilityCheckTimeout: this.queryRunnerEndpointAvailabilityCheckTimeout,
      logger: (message: string) => process.stderr.write(`${message}\n`),
      additionalUrlParams: new URLSearchParams(this.queryRunnerUrlParams),
      timeout: this.queryTimeoutFallback,
      recoveryQuery: 'ASK { ?s ?p ?o }',
      recordTimestamps: <RecordedTimestamps> this.queryRunnerRecordTimestamps,
    }).runWithRawResults({
      async onStart() {
        // Collect stats
        stopEndpointStats = await endpointProcessHandler.startCollectingStats();

        // Breakpoint right before starting queries.
        if (context.breakpointBarrier) {
          await context.breakpointBarrier();
        }
      },
      async onStop() {
        stopEndpointStats();
      },
    });

    // Write results
    const resultSerializer = new ResultSerializerCsv();
    const resultsOutput = context.experimentPaths.output;
    if (!await fs.pathExists(resultsOutput)) {
      await fs.mkdir(resultsOutput);
    }
    context.logger.info(`Writing results to ${resultsOutput}\n`);
    await resultSerializer.serialize(Path.join(resultsOutput, 'query-times.csv'), results.aggregateResults);

    if (results.rawResults) {
      const resultSerializerRaw: IResultSerializer = new ResultSerializerRaw();
      await resultSerializerRaw.serialize(Path.join(resultsOutput, 'query-results-raw.json'), results.rawResults);
    }

    // Close process safely
    await closeProcess();
  }

  public async clean(context: ITaskContext, cleanTargets: ICleanTargets): Promise<void> {
    await this.hookSparqlEndpoint.clean(context, cleanTargets);
  }
}
