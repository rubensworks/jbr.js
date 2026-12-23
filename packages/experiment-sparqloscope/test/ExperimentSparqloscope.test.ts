import * as os from 'node:os';
import * as Path from 'node:path';
import * as fs from 'fs-extra';
import type { Hook, ITaskContext, ProcessHandler } from 'jbr';
import { createExperimentPaths } from 'jbr';
import { SparqlBenchmarkRunner } from 'sparql-benchmark-runner';
import { TestLogger } from '../../jbr/test/TestLogger';
import { ExperimentSparqloscope } from '../lib/ExperimentSparqloscope';

let sparqlBenchmarkRun: any;

jest.mock<any>('sparql-benchmark-runner', () => ({
  ...jest.requireActual('sparql-benchmark-runner'),
  SparqlBenchmarkRunner: jest.fn().mockImplementation((options: any) => {
    options.logger('Test logger');
    return {
      runWithRawResults: sparqlBenchmarkRun,
    };
  }),
}));

describe('ExperimentSparqloscope', () => {
  const benchmark = `join-2 [JOIN of [two] predicates]\tSELECT * WHERE { ?s <ex:a> ?a . ?s <ex:b> ?b }
strlen [String length]\tSELECT (STRLEN(?o) AS ?l) WHERE { ?s <ex:a> ?o }
`;
  let dir: string;
  let generated: string;
  let output: string;
  let context: ITaskContext;
  let hookSparqlEndpoint: Hook;
  let endpointHandlerStopCollectingStats: any;
  let endpointHandler: ProcessHandler;
  let generatorOutput: string | undefined;
  let fetchSpy: jest.SpyInstance;

  function createExperiment(
    options: { dataset?: string; sampleRate?: number; recordTimestamps?: string; endpointUrlExternal?: string } = {},
  ): ExperimentSparqloscope {
    const experiment = new ExperimentSparqloscope(
      options.dataset ?? 'input/data.nt',
      options.sampleRate ?? 1,
      2,
      'seed',
      '10G',
      hookSparqlEndpoint,
      'http://localhost:3001/sparql',
      options.endpointUrlExternal,
      3,
      1,
      0,
      1_000,
      {},
      600,
      options.recordTimestamps,
    );
    jest.spyOn(experiment.httpAvailabilityLatch, 'sleepUntilAvailable').mockResolvedValue();
    return experiment;
  }

  beforeEach(async() => {
    dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'jbr-sparqloscope-'));
    const experimentPaths = createExperimentPaths(dir);
    ({ generated, output } = experimentPaths);
    await fs.ensureDir(generated);
    await fs.outputFile(Path.join(dir, 'input', 'data.nt'), '<ex:s> <ex:a> <ex:o> .\n');
    generatorOutput = benchmark;
    context = {
      cwd: dir,
      experimentPaths,
      experimentName: 'EXP',
      mainModulePath: 'MMP',
      verbose: true,
      closeExperiment: jest.fn(),
      cleanupHandlers: [],
      logger: <any> new TestLogger(),
      docker: <any> {
        containerCreator: {
          start: jest.fn(async() => ({
            async join() {
              if (generatorOutput !== undefined) {
                await fs.writeFile(Path.join(generated, 'sparqloscope.benchmark.tsv'), generatorOutput);
              }
            },
          })),
        },
        imageBuilder: {
          build: jest.fn(),
          getImageName: jest.fn(() => 'IMG'),
        },
      },
    };
    endpointHandlerStopCollectingStats = jest.fn();
    endpointHandler = {
      close: jest.fn(),
      startCollectingStats: jest.fn(async() => endpointHandlerStopCollectingStats),
      join: jest.fn(),
      addTerminationHandler: jest.fn(),
      removeTerminationHandler: jest.fn(),
    };
    hookSparqlEndpoint = <any> {
      prepare: jest.fn(),
      start: jest.fn(() => endpointHandler),
      clean: jest.fn(),
    };
    sparqlBenchmarkRun = jest.fn(async({ onStart, onStop }) => {
      await onStart();
      await onStop();
      return { aggregateResults: [], rawResults: []};
    });
    fetchSpy = jest.spyOn(globalThis, 'fetch')
      .mockImplementation(async() => new Response('<ex:s> <ex:a> "downloaded" .\n'));
    jest.spyOn(<any> process, 'on').mockImplementation();
    jest.mocked(SparqlBenchmarkRunner).mockClear();
  });

  afterEach(async() => {
    jest.restoreAllMocks();
    await fs.remove(dir);
  });

  describe('constructor', () => {
    it('should record all result timestamps by default', () => {
      expect(createExperiment().queryRunnerRecordTimestamps).toBe('all');
    });

    it.each([ 'all', 'first', 'none' ])('should accept recording %s result timestamps', (recordTimestamps) => {
      expect(createExperiment({ recordTimestamps }).queryRunnerRecordTimestamps).toBe(recordTimestamps);
    });

    it('should throw on an invalid value for recording result timestamps', () => {
      expect(() => createExperiment({ recordTimestamps: 'some' }))
        .toThrow(`Invalid queryRunnerRecordTimestamps 'some', must be one of all, first, none`);
    });

    it('should default to the endpoint URL for availability checks', () => {
      expect(createExperiment().endpointUrlExternal).toBe('http://localhost:3001/sparql');
      expect(createExperiment({ endpointUrlExternal: 'http://localhost:3001/' }).endpointUrlExternal)
        .toBe('http://localhost:3001/');
    });
  });

  describe('prepare', () => {
    it('should prepare a local dataset and its queries', async() => {
      await createExperiment().prepare(context, false);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, false);
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8')).resolves.toBe('<ex:s> <ex:a> <ex:o> .\n');
      expect(context.docker.imageBuilder.build).toHaveBeenCalledWith({
        cwd: ExperimentSparqloscope.TEMPLATES_PATH,
        dockerFile: 'Dockerfile',
        auxiliaryFiles: [ 'generate.sh' ],
        imageName: 'IMG',
        logger: context.logger,
      });
      expect(context.docker.containerCreator.start).toHaveBeenCalledWith({
        imageName: 'IMG',
        cmdArgs: [ '10G' ],
        hostConfig: { Binds: [ `${generated}:/data` ]},
        logFilePath: Path.join(output, 'logs', 'sparqloscope-generation.txt'),
      });
      await expect(fs.readdir(Path.join(generated, 'queries'))).resolves.toEqual([ 'join-2.sparql', 'strlen.sparql' ]);
      await expect(fs.readFile(Path.join(generated, 'queries', 'join-2.sparql'), 'utf8'))
        .resolves.toBe('SELECT * WHERE { ?s <ex:a> ?a . ?s <ex:b> ?b }\n');
      await expect(fs.pathExists(Path.join(output, 'logs'))).resolves.toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should provide all files of the Docker image', async() => {
      await expect(fs.readdir(ExperimentSparqloscope.TEMPLATES_PATH)).resolves
        .toEqual([ 'Dockerfile', 'generate.sh' ]);
    });

    it('should download a remote dataset', async() => {
      await createExperiment({ dataset: 'http://example.org/path/data.nt?a=b' }).prepare(context, false);

      expect(fetchSpy).toHaveBeenCalledWith('http://example.org/path/data.nt?a=b');
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8'))
        .resolves.toBe('<ex:s> <ex:a> "downloaded" .\n');
      await expect(fs.readdir(generated)).resolves
        .toEqual([ 'dataset.nt', 'queries', 'source-data.nt', 'sparqloscope.benchmark.tsv' ]);
    });

    it('should reuse an earlier download unless forced', async() => {
      await fs.writeFile(Path.join(generated, 'source-data.nt'), '<ex:s> <ex:a> "earlier" .\n');
      const experiment = createExperiment({ dataset: 'http://example.org/data.nt' });

      await experiment.prepare(context, false);
      expect(fetchSpy).not.toHaveBeenCalled();
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8'))
        .resolves.toBe('<ex:s> <ex:a> "earlier" .\n');

      await experiment.prepare(context, true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8'))
        .resolves.toBe('<ex:s> <ex:a> "downloaded" .\n');
    });

    it('should throw if the dataset can not be downloaded', async() => {
      fetchSpy.mockImplementation(async() => new Response('', { status: 404 }));
      await expect(createExperiment({ dataset: 'https://example.org/data.nt' }).prepare(context, false))
        .rejects.toThrow('Could not download https://example.org/data.nt: HTTP 404');
    });

    it('should sample the dataset', async() => {
      await createExperiment({ sampleRate: 0 }).prepare(context, false);
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8')).resolves.toBe('');
    });

    it('should skip existing files unless forced', async() => {
      await fs.writeFile(Path.join(generated, 'dataset.nt'), 'EXISTING');
      await fs.outputFile(Path.join(generated, 'queries', 'old.sparql'), 'EXISTING');

      await createExperiment().prepare(context, false);
      expect(context.docker.containerCreator.start).not.toHaveBeenCalled();
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8')).resolves.toBe('EXISTING');
      await expect(fs.readdir(Path.join(generated, 'queries'))).resolves.toEqual([ 'old.sparql' ]);

      await createExperiment().prepare(context, true);
      await expect(fs.readFile(Path.join(generated, 'dataset.nt'), 'utf8')).resolves.toBe('<ex:s> <ex:a> <ex:o> .\n');
      await expect(fs.readdir(Path.join(generated, 'queries'))).resolves.toEqual([ 'join-2.sparql', 'strlen.sparql' ]);
    });

    it('should throw if no queries were generated', async() => {
      generatorOutput = undefined;
      await fs.writeFile(Path.join(generated, 'sparqloscope.benchmark.tsv'), 'OLD');
      await expect(createExperiment().prepare(context, false))
        .rejects.toThrow(`Could not generate the Sparqloscope queries, check the generation logs in ${Path.join(output, 'logs', 'sparqloscope-generation.txt')}`);
      await expect(fs.pathExists(Path.join(generated, 'queries'))).resolves.toBe(false);
    });
  });

  describe('run', () => {
    beforeEach(async() => {
      await fs.outputFile(Path.join(generated, 'queries', 'join-2.sparql'), 'JOIN\n');
      await fs.outputFile(Path.join(generated, 'queries', 'strlen.sparql'), 'STRLEN\n');
    });

    it('should run all queries', async() => {
      const experiment = createExperiment({ recordTimestamps: 'first' });
      await experiment.run(context);

      expect(hookSparqlEndpoint.start).toHaveBeenCalledWith(context);
      expect(experiment.httpAvailabilityLatch.sleepUntilAvailable)
        .toHaveBeenCalledWith(context, 'http://localhost:3001/sparql');
      expect(SparqlBenchmarkRunner).toHaveBeenCalledWith(expect.objectContaining({
        endpoint: 'http://localhost:3001/sparql',
        endpointUpCheck: 'http://localhost:3001/sparql',
        querySets: { 'join-2': [ 'JOIN' ], strlen: [ 'STRLEN' ]},
        replication: 3,
        warmup: 1,
        requestDelay: 0,
        availabilityCheckTimeout: 1_000,
        timeout: 600,
        recoveryQuery: 'ASK { ?s ?p ?o }',
        recordTimestamps: 'first',
      }));
      expect(endpointHandler.startCollectingStats).toHaveBeenCalledTimes(1);
      expect(endpointHandlerStopCollectingStats).toHaveBeenCalledTimes(1);
      expect(endpointHandler.close).toHaveBeenCalledTimes(1);
      await expect(fs.readdir(output)).resolves.toEqual([ 'logs', 'query-results-raw.json', 'query-times.csv' ]);
      await expect(fs.readFile(Path.join(output, 'logs', 'load-time.csv'), 'utf8')).resolves.toMatch(/^time\n\d+$/u);
    });

    it('should only run queries that match the filter', async() => {
      await createExperiment().run({ ...context, filter: '^join-' });
      expect(SparqlBenchmarkRunner).toHaveBeenCalledWith(expect.objectContaining({
        querySets: { 'join-2': [ 'JOIN' ]},
      }));
    });

    it('should not write raw results if there are none', async() => {
      sparqlBenchmarkRun = jest.fn(async({ onStart, onStop }) => {
        await onStart();
        await onStop();
        return { aggregateResults: []};
      });
      await createExperiment().run(context);
      await expect(fs.readdir(output)).resolves.toEqual([ 'logs', 'query-times.csv' ]);
    });

    it('should wait for the breakpoint before running queries', async() => {
      const breakpointBarrier = jest.fn(async() => {
        expect(endpointHandler.close).not.toHaveBeenCalled();
      });
      await createExperiment().run(<any> { ...context, breakpointBarrier });
      expect(breakpointBarrier).toHaveBeenCalledTimes(1);
      expect(endpointHandler.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('clean', () => {
    it('should clean the hook', async() => {
      await createExperiment().clean(context, { docker: true });
      expect(hookSparqlEndpoint.clean).toHaveBeenCalledWith(context, { docker: true });
    });
  });
});
