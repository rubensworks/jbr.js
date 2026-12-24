import * as Path from 'node:path';
import * as fs from 'fs-extra';
import { HttpAvailabilityLatch, ProcessHandlerComposite, startHooks, ZenodoArchive } from 'jbr';
import type { Experiment, Hook, ICleanTargets, ITaskContext, IRunTaskContext } from 'jbr';
import type { IResultSerializer } from 'sparql-benchmark-runner';
import {
  QueryLoaderFile,
  ResultSerializerCsv,
  ResultSerializerRaw,
  SparqlBenchmarkRunner,
} from 'sparql-benchmark-runner';
import { writeDistinctTriples } from './QuadsToTriples';

/**
 * The paths of the generated files.
 */
export interface IFedShopPaths {
  datasets: string;
  queries: string;
  results: string;
  manifest: string;
}

/**
 * An experiment instance for FedShop, a benchmark for SPARQL endpoint federation over e-commerce data,
 * where each federation member is a vendor or a rating site.
 */
export class ExperimentFedShop implements Experiment {
  public static readonly QUERIES = [
    'q01',
    'q02',
    'q03',
    'q04',
    'q05',
    'q06',
    'q07',
    'q08',
    'q09',
    'q10',
    'q11',
    'q12',
  ];

  public static readonly DATASET_ARCHIVE = 'fedshop_dataset.zip';
  public static readonly QUERY_ARCHIVE = 'gen-model.zip';
  /**
   * The query archive is small enough to download entirely in a single request,
   * instead of one request per query and expected result.
   */
  public static readonly QUERY_ARCHIVE_TAIL_BYTES = 128 * 1024 * 1024;

  public readonly httpAvailabilityLatch = new HttpAvailabilityLatch();
  public readonly zenodoRecord: string;
  public readonly batch: number;
  public readonly queries: string[];
  public readonly queryInstances: number;
  public readonly hookSparqlEndpoint: Hook;
  public readonly hookSparqlEndpointSources: Hook[];
  public readonly endpointUrl: string;
  public readonly endpointUrlExternal: string;
  public readonly sourceUrlsExternal: string[];
  public readonly sourceStartConcurrency: number;
  public readonly queryRunnerReplication: number;
  public readonly queryRunnerWarmupRounds: number;
  public readonly queryRunnerRequestDelay: number;
  public readonly queryRunnerEndpointAvailabilityCheckTimeout: number;
  public readonly queryRunnerUrlParams: Record<string, any>;
  public readonly queryTimeoutFallback: number | undefined;
  public readonly queryRunnerCountersUrl: string | undefined;

  /**
   * @param zenodoRecord - The Zenodo record of FedShop to download from.
   * @param batch - The batch, from 0 to 9, which determines the federation members: batch b has 10 * (b + 1) vendors
   *                and as many rating sites.
   * @param queries - The query templates to include.
   * @param queryInstances - The number of instances of each query template to include, from 1 to 10.
   * @param hookSparqlEndpoint - The SPARQL endpoint of the federation engine that is benchmarked.
   * @param hookSparqlEndpointSources - The SPARQL endpoints of the federation members.
   * @param endpointUrl - The URL of the SPARQL endpoint of the federation engine.
   * @param endpointUrlExternal - The URL to check if the SPARQL endpoint of the federation engine is available.
   * @param sourceUrlsExternal - The URLs to check if each source is available.
   * @param sourceStartConcurrency - The maximum number of sources that are starting at the same time.
   * @param queryRunnerReplication - The number of replication runs.
   * @param queryRunnerWarmupRounds - The number of warmup runs.
   * @param queryRunnerRequestDelay - The delay between requests in milliseconds.
   * @param queryRunnerEndpointAvailabilityCheckTimeout - The timeout of the availability check in milliseconds.
   * @param queryRunnerUrlParams - URL parameters to pass to the SPARQL endpoint. @range {json}
   * @param queryTimeoutFallback - A timeout in milliseconds for a single query, as fallback for the endpoint's timeout.
   * @param queryRunnerCountersUrl - A URL of JSON counters to read before and after each query.
   */
  public constructor(
    zenodoRecord: string,
    batch: number,
    queries: string[],
    queryInstances: number,
    hookSparqlEndpoint: Hook,
    hookSparqlEndpointSources: Hook[],
    endpointUrl: string,
    endpointUrlExternal: string | undefined,
    sourceUrlsExternal: string[] | undefined,
    sourceStartConcurrency: number,
    queryRunnerReplication: number,
    queryRunnerWarmupRounds: number,
    queryRunnerRequestDelay: number,
    queryRunnerEndpointAvailabilityCheckTimeout: number,
    queryRunnerUrlParams: Record<string, any>,
    queryTimeoutFallback: number | undefined,
    queryRunnerCountersUrl: string | undefined,
  ) {
    this.zenodoRecord = zenodoRecord;
    this.batch = batch;
    this.queries = queries;
    this.queryInstances = queryInstances;
    this.hookSparqlEndpoint = hookSparqlEndpoint;
    this.hookSparqlEndpointSources = hookSparqlEndpointSources;
    this.endpointUrl = endpointUrl;
    this.endpointUrlExternal = endpointUrlExternal ?? endpointUrl;
    this.sourceUrlsExternal = sourceUrlsExternal ?? [];
    this.sourceStartConcurrency = sourceStartConcurrency;
    this.queryRunnerReplication = queryRunnerReplication;
    this.queryRunnerWarmupRounds = queryRunnerWarmupRounds;
    this.queryRunnerRequestDelay = queryRunnerRequestDelay;
    this.queryRunnerEndpointAvailabilityCheckTimeout = queryRunnerEndpointAvailabilityCheckTimeout;
    this.queryRunnerUrlParams = queryRunnerUrlParams;
    this.queryTimeoutFallback = queryTimeoutFallback;
    this.queryRunnerCountersUrl = queryRunnerCountersUrl;
  }

  /**
   * The paths of the generated files.
   * @param generated The generated directory.
   */
  public static getPaths(generated: string): IFedShopPaths {
    return {
      datasets: Path.join(generated, 'datasets'),
      queries: Path.join(generated, 'queries'),
      results: Path.join(generated, 'results'),
      manifest: Path.join(generated, 'manifest.json'),
    };
  }

  /**
   * The federation members of a batch, in the order of FedShop: first the vendors, then the rating sites.
   * @param batch A batch.
   */
  public static getMembers(batch: number): string[] {
    const count = 10 * (batch + 1);
    return [
      ...Array.from({ length: count }, (_, i) => `vendor${i}`),
      ...Array.from({ length: count }, (_, i) => `ratingsite${i}`),
    ];
  }

  /**
   * The contents of the manifest, which identify the generated files.
   */
  public getManifest(): Record<string, any> {
    return {
      source: `https://zenodo.org/records/${this.zenodoRecord}`,
      batch: this.batch,
      members: ExperimentFedShop.getMembers(this.batch),
      queries: this.queries,
      queryInstances: this.queryInstances,
    };
  }

  public async prepare(context: ITaskContext, forceOverwriteGenerated: boolean): Promise<void> {
    const paths = ExperimentFedShop.getPaths(context.experimentPaths.generated);

    // Prepare hooks
    await this.hookSparqlEndpoint.prepare(context, forceOverwriteGenerated);
    for (const hook of this.hookSparqlEndpointSources) {
      await hook.prepare(context, forceOverwriteGenerated);
    }

    // Ensure logs directory exists
    await fs.ensureDir(Path.join(context.experimentPaths.output, 'logs'));

    // The generated files may have been obtained elsewhere, such as an archive of a previous prepare step.
    context.logger.info(`Preparing FedShop batch ${this.batch}`);
    if (!forceOverwriteGenerated && await this.isGenerated(paths)) {
      context.logger.info(`  Skipped`);
      return;
    }
    await fs.remove(paths.manifest);

    context.logger.info(`Downloading the federation members from Zenodo record ${this.zenodoRecord}`);
    await this.prepareDatasets(context, paths, forceOverwriteGenerated);
    context.logger.info(`Downloading the queries and expected results from Zenodo record ${this.zenodoRecord}`);
    await this.prepareQueries(paths);

    await fs.writeFile(paths.manifest, `${JSON.stringify(this.getManifest(), null, 2)}\n`, 'utf8');
  }

  /**
   * Check if the generated files match the parameters of this experiment.
   * @param paths The paths of the generated files.
   */
  public async isGenerated(paths: IFedShopPaths): Promise<boolean> {
    if (!await fs.pathExists(paths.manifest) ||
      JSON.stringify(await fs.readJson(paths.manifest)) !== JSON.stringify(this.getManifest())) {
      return false;
    }
    const files = [
      ...ExperimentFedShop.getMembers(this.batch).map(member => Path.join(paths.datasets, `${member}.nt`)),
      ...this.queries.map(query => Path.join(paths.queries, `${query}.sparql`)),
    ];
    for (const file of files) {
      if (!await fs.pathExists(file)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Write the distinct triples of each federation member of the batch to an N-Triples file,
   * as the members are named graphs in the archive.
   * @param context The task context.
   * @param paths The paths of the generated files.
   * @param forceOverwriteGenerated If existing files must be generated again.
   */
  public async prepareDatasets(
    context: ITaskContext,
    paths: IFedShopPaths,
    forceOverwriteGenerated: boolean,
  ): Promise<void> {
    await fs.ensureDir(paths.datasets);
    const remaining = new Set(ExperimentFedShop.getMembers(this.batch));
    await new ZenodoArchive(this.zenodoRecord, ExperimentFedShop.DATASET_ARCHIVE)
      .readEntries(async(entry, openReadStream) => {
        const member = Path.basename(entry.fileName, '.nq');
        if (!entry.fileName.endsWith('.nq') || !remaining.delete(member)) {
          return;
        }
        const file = Path.join(paths.datasets, `${member}.nt`);
        if (!forceOverwriteGenerated && await fs.pathExists(file)) {
          context.logger.info(`  ${member} already exists`);
          return;
        }
        context.logger.info(`  Downloading ${member} (${Math.round(entry.compressedSize / 1024 / 1024)} MiB)`);
        const triples = await writeDistinctTriples(await openReadStream(), file);
        context.logger.info(`  Wrote ${triples} distinct triples of ${member}`);
      });
    if (remaining.size > 0) {
      throw new Error(`The FedShop archive does not contain the federation members ${[ ...remaining ].join(', ')}`);
    }
  }

  /**
   * Write the instances of each query template to a single file, separated by blank lines,
   * and the expected results of each instance over the batch as CSV.
   * @param paths The paths of the generated files.
   */
  public async prepareQueries(paths: IFedShopPaths): Promise<void> {
    const queries = new Set(this.queries);
    const queryFiles: Record<string, string> = {};
    const resultFiles: Record<string, string> = {};
    await new ZenodoArchive(
      this.zenodoRecord,
      ExperimentFedShop.QUERY_ARCHIVE,
      undefined,
      ExperimentFedShop.QUERY_ARCHIVE_TAIL_BYTES,
    ).readEntries(async(entry, openReadStream) => {
      const match = /^benchmark\/generation\/(q\d+)\/instance_(\d+)\/(injected\.sparql|batch_(\d+)\/results\.csv)$/u
        .exec(entry.fileName);
      if (!match || !queries.has(match[1]) || Number(match[2]) >= this.queryInstances ||
        (match[4] !== undefined && Number(match[4]) !== this.batch)) {
        return;
      }
      const contents = Buffer.concat(await (await openReadStream()).toArray()).toString('utf8');
      if (match[4] === undefined) {
        queryFiles[`${match[1]}/${match[2]}`] = contents;
      } else {
        resultFiles[`${match[1]}/${match[2]}`] = contents;
      }
    });

    // The run step loads all query files, so files of previously included queries are removed.
    await fs.emptyDir(paths.queries);
    await fs.emptyDir(paths.results);
    for (const query of this.queries) {
      const instances: string[] = [];
      for (let instance = 0; instance < this.queryInstances; instance++) {
        const id = `${query}/${instance}`;
        if (queryFiles[id] === undefined || resultFiles[id] === undefined) {
          throw new Error(`The FedShop archive does not contain instance ${instance} of ${query} for batch ${this.batch}`);
        }
        // Sparql-benchmark-runner separates the queries in a file by blank lines.
        instances.push(queryFiles[id].split('\n').filter(line => line.trim().length > 0).join('\n'));
        await fs.outputFile(Path.join(paths.results, query, `${instance}.csv`), resultFiles[id], 'utf8');
      }
      await fs.writeFile(Path.join(paths.queries, `${query}.sparql`), `${instances.join('\n\n')}\n`, 'utf8');
    }
  }

  public async run(context: IRunTaskContext): Promise<void> {
    await fs.ensureDir(Path.join(context.experimentPaths.output, 'logs'));
    const startTime = performance.now();
    const sources = await startHooks(
      context,
      this.hookSparqlEndpointSources.map((hook, i) => ({ hook, availabilityUrl: this.sourceUrlsExternal[i] })),
      this.httpAvailabilityLatch,
      this.sourceStartConcurrency,
    );
    const engine = await startHooks(context, [
      { hook: this.hookSparqlEndpoint, availabilityUrl: this.endpointUrlExternal },
    ], this.httpAvailabilityLatch);
    await fs.writeFile(Path.join(context.experimentPaths.output, 'logs', 'load-time.csv'), `time\n${Math.round(performance.now() - startTime)}`, 'utf-8');

    // Determine query sets
    const paths = ExperimentFedShop.getPaths(context.experimentPaths.generated);
    let querySets = await new QueryLoaderFile({ path: paths.queries, extensions: [ '.sparql' ]}).loadQueries();
    if (context.filter) {
      const filterRegex = new RegExp(context.filter, 'u');
      querySets = Object.fromEntries(Object.entries(querySets)
        .filter(entry => filterRegex.test(entry[0])));
    }

    // Initiate SPARQL benchmark runner
    const processHandlerComposite = new ProcessHandlerComposite([
      ...sources.processHandlers,
      ...engine.processHandlers,
    ]);
    let stopStats: () => void;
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
      countersUrl: this.queryRunnerCountersUrl,
    }).runWithRawResults({
      async onStart() {
        // Collect stats
        stopStats = await processHandlerComposite.startCollectingStats();

        // Breakpoint right before starting queries.
        if (context.breakpointBarrier) {
          await context.breakpointBarrier();
        }
      },
      async onStop() {
        stopStats();
      },
    });

    // Write results
    const resultsOutput = context.experimentPaths.output;
    context.logger.info(`Writing results to ${resultsOutput}\n`);
    await new ResultSerializerCsv().serialize(Path.join(resultsOutput, 'query-times.csv'), results.aggregateResults);
    if (results.rawResults) {
      const resultSerializerRaw: IResultSerializer = new ResultSerializerRaw();
      await resultSerializerRaw.serialize(Path.join(resultsOutput, 'query-results-raw.json'), results.rawResults);
    }

    // Close processes safely, the federation engine first
    await engine.close();
    await sources.close();
  }

  public async clean(context: ITaskContext, cleanTargets: ICleanTargets): Promise<void> {
    await this.hookSparqlEndpoint.clean(context, cleanTargets);
    for (const hook of this.hookSparqlEndpointSources) {
      await hook.clean(context, cleanTargets);
    }
  }
}
