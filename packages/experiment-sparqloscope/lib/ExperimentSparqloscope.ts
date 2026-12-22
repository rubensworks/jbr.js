import * as Path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import * as fs from 'fs-extra';
import { HttpAvailabilityLatch, secureProcessHandler } from 'jbr';
import type { Experiment, Hook, ICleanTargets, ITaskContext, IRunTaskContext } from 'jbr';
import type { IResultSerializer, RecordedTimestamps } from 'sparql-benchmark-runner';
import {
  SparqlBenchmarkRunner,
  QueryLoaderFile,
  ResultSerializerCsv,
  ResultSerializerRaw,
} from 'sparql-benchmark-runner';
import { DatasetSampler } from './DatasetSampler';

/**
 * An experiment instance for Sparqloscope,
 * which generates queries that each evaluate a single SPARQL feature for any given dataset.
 */
export class ExperimentSparqloscope implements Experiment {
  public static readonly RECORDED_TIMESTAMPS = [ 'all', 'first', 'none' ];
  public static readonly TEMPLATES_PATH = Path.join(__dirname, 'templates');
  public readonly httpAvailabilityLatch = new HttpAvailabilityLatch();
  public readonly dataset: string;
  public readonly sampleRate: number;
  public readonly sampleHops: number;
  public readonly sampleSeed: string;
  public readonly generatorMemory: string;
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
   * @param dataset - The URL or path of an N-Triples file, which must be gzip-compressed if it ends with .gz.
   * @param sampleRate - The fraction of IRI subjects to sample, where 1 uses the full dataset. @range {double}
   * @param sampleHops - The number of hops from sampled subjects over which other subjects are included in the sample.
   * @param sampleSeed - The seed for sampling.
   * @param generatorMemory - The memory limit of the QLever server that is used to generate the queries.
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
   */
  public constructor(
    dataset: string,
    sampleRate: number,
    sampleHops: number,
    sampleSeed: string,
    generatorMemory: string,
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
  ) {
    this.dataset = dataset;
    this.sampleRate = sampleRate;
    this.sampleHops = sampleHops;
    this.sampleSeed = sampleSeed;
    this.generatorMemory = generatorMemory;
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
    if (!ExperimentSparqloscope.RECORDED_TIMESTAMPS.includes(this.queryRunnerRecordTimestamps)) {
      throw new Error(`Invalid queryRunnerRecordTimestamps '${this.queryRunnerRecordTimestamps}', must be one of ${ExperimentSparqloscope.RECORDED_TIMESTAMPS.join(', ')}`);
    }
  }

  public async prepare(context: ITaskContext, forceOverwriteGenerated: boolean): Promise<void> {
    const generated = context.experimentPaths.generated;

    // Prepare hook
    await this.hookSparqlEndpoint.prepare(context, forceOverwriteGenerated);

    // Ensure logs directory exists
    await fs.ensureDir(Path.join(context.experimentPaths.output, 'logs'));

    // Prepare dataset
    const datasetPath = Path.join(generated, 'dataset.nt');
    context.logger.info(`Preparing Sparqloscope dataset`);
    if (!forceOverwriteGenerated && await fs.pathExists(datasetPath)) {
      context.logger.info(`  Skipped`);
    } else {
      const triples = await new DatasetSampler({
        input: await this.obtainDataset(context, forceOverwriteGenerated),
        output: datasetPath,
        rate: this.sampleRate,
        hops: this.sampleRate < 1 ? this.sampleHops : 0,
        seed: this.sampleSeed,
        log: message => context.logger.info(message),
      }).sample();
      context.logger.info(`  Wrote ${triples} triples`);
    }

    // Generate queries
    const queriesPath = Path.join(generated, 'queries');
    context.logger.info(`Generating Sparqloscope queries`);
    if (!forceOverwriteGenerated && await fs.pathExists(queriesPath)) {
      context.logger.info(`  Skipped`);
    } else {
      const count = await this.generateQueries(context, queriesPath);
      context.logger.info(`  Generated ${count} queries`);
    }
  }

  /**
   * Obtain the path to the configured dataset, which is downloaded first if it is a URL.
   * @param context Task context.
   * @param forceOverwriteGenerated If an earlier download must be overwritten.
   */
  protected async obtainDataset(context: ITaskContext, forceOverwriteGenerated: boolean): Promise<string> {
    if (!/^https?:\/\//u.test(this.dataset)) {
      return Path.resolve(context.experimentPaths.root, this.dataset);
    }
    const path = Path.join(context.experimentPaths.generated, `source-${Path.basename(new URL(this.dataset).pathname)}`);
    if (forceOverwriteGenerated || !await fs.pathExists(path)) {
      context.logger.info(`  Downloading ${this.dataset}`);
      const response = await fetch(this.dataset);
      if (!response.ok) {
        throw new Error(`Could not download ${this.dataset}: HTTP ${response.status}`);
      }
      // Only use the final name once the download is complete
      await pipeline(Readable.fromWeb(<ReadableStream> response.body), fs.createWriteStream(`${path}.part`));
      await fs.move(`${path}.part`, path, { overwrite: true });
    }
    return path;
  }

  /**
   * Generate the queries for the prepared dataset by running the Sparqloscope generator over QLever in Docker.
   * @param context Task context.
   * @param queriesPath Output directory for the queries.
   * @return The number of generated queries.
   */
  protected async generateQueries(context: ITaskContext, queriesPath: string): Promise<number> {
    const benchmarkPath = Path.join(context.experimentPaths.generated, 'sparqloscope.benchmark.tsv');
    const logFilePath = Path.join(context.experimentPaths.output, 'logs', 'sparqloscope-generation.txt');
    const imageName = context.docker.imageBuilder.getImageName(context, 'sparqloscope');
    await fs.remove(benchmarkPath);
    await context.docker.imageBuilder.build({
      cwd: ExperimentSparqloscope.TEMPLATES_PATH,
      dockerFile: 'Dockerfile',
      auxiliaryFiles: [ 'generate.sh' ],
      imageName,
      logger: context.logger,
    });
    await (await context.docker.containerCreator.start({
      imageName,
      cmdArgs: [ this.generatorMemory ],
      hostConfig: {
        Binds: [
          `${context.experimentPaths.generated}:/data`,
        ],
      },
      logFilePath,
    // eslint-disable-next-line unicorn/require-array-join-separator -- not an array join
    })).join();
    if (!await fs.pathExists(benchmarkPath)) {
      throw new Error(`Could not generate the Sparqloscope queries, check the generation logs in ${logFilePath}`);
    }

    // Each line contains a query name, its description in square brackets, a tab, and the query
    const lines = (await fs.readFile(benchmarkPath, 'utf8')).trim().split('\n');
    await fs.emptyDir(queriesPath);
    for (const line of lines) {
      const [ , name, query ] = /^(\S+) \[.*\]\t(.*)$/u.exec(line)!;
      await fs.writeFile(Path.join(queriesPath, `${name}.sparql`), `${query}\n`, 'utf8');
    }
    return lines.length;
  }

  public async run(context: IRunTaskContext): Promise<void> {
    await fs.ensureDir(Path.join(context.experimentPaths.output, 'logs'));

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
      extensions: [ '.sparql' ],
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
