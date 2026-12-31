import Path from 'node:path';
import type { Hook, IHdtConverterOptions, ITaskContext, ProcessHandler } from 'jbr';
import { HdtConverter, createExperimentPaths } from 'jbr';
import { SparqlBenchmarkRunner } from 'sparql-benchmark-runner';
import { TestLogger } from '../../jbr/test/TestLogger';
import { ExperimentWatDiv } from '../lib/ExperimentWatDiv';

let sparqlBenchmarkRun: any;
let resultSerializerSerialize: any;
let resultSerializerRawSerialize: any;

jest.mock<any>('sparql-benchmark-runner', () => ({
  SparqlBenchmarkRunner: jest.fn().mockImplementation((options: any) => {
    options.logger('Test logger');
    return {
      runWithRawResults: sparqlBenchmarkRun,
    };
  }),
  QueryLoaderFile: jest.fn().mockImplementation(() => ({
    loadQueries: jest.fn().mockResolvedValue({
      C1: 'path/C1',
      C2: 'path/C2',
      C3: 'path/C3',
    }),
  })),
  ResultSerializerCsv: jest.fn().mockImplementation(() => ({
    serialize: resultSerializerSerialize,
  })),
  ResultSerializerRaw: jest.fn().mockImplementation(() => ({
    serialize: resultSerializerRawSerialize,
  })),
}));

let files: Record<string, boolean | string> = {};
let filesOut: Record<string, boolean | string> = {};
let dirsOut: Record<string, boolean | string> = {};
jest.mock<any>('fs-extra', () => ({
  ...jest.requireActual('fs-extra'),
  async pathExists(path: string) {
    return path in files;
  },
  async mkdir(dirPath: string) {
    dirsOut[dirPath] = true;
  },
  createWriteStream: jest.fn((path: string) => {
    filesOut[path] = true;
  }),
  async ensureDir(dirPath: string) {
    dirsOut[dirPath] = true;
  },
  async writeFile(path: string) {
    filesOut[path] = true;
  },
}));

describe('ExperimentWatDiv', () => {
  let context: ITaskContext;
  let hookSparqlEndpoint: Hook;
  let endpointHandlerStopCollectingStats: any;
  let endpointHandler: ProcessHandler;
  let experiment: ExperimentWatDiv;
  let hdtGenerate: jest.SpyInstance;
  beforeEach(() => {
    context = {
      cwd: 'CWD',
      experimentPaths: createExperimentPaths('CWD'),
      experimentName: 'EXP',
      mainModulePath: 'MMP',
      verbose: true,
      closeExperiment: jest.fn(),
      cleanupHandlers: [],
      logger: <any> new TestLogger(),
      docker: <any> {
        containerCreator: <any> {
          start: jest.fn(async() => endpointHandler),
        },
        imagePuller: {
          pull: jest.fn(),
        },
      },
    };
    endpointHandlerStopCollectingStats = jest.fn();
    endpointHandler = {
      close: jest.fn(),
      startCollectingStats: jest.fn(() => endpointHandlerStopCollectingStats),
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
      return {
        aggregateResults: {},
        rawResults: {},
      };
    });
    resultSerializerSerialize = jest.fn();
    resultSerializerRawSerialize = jest.fn();
    experiment = new ExperimentWatDiv(
      1,
      5,
      1,
      true,
      hookSparqlEndpoint,
      'http://localhost:3001/sparql',
      undefined,
      3,
      1,
      0,
      1_000,
      {},
      600,
    );
    files = {};
    dirsOut = {};
    filesOut = {};
    hdtGenerate = jest.spyOn(HdtConverter.prototype, 'generate').mockResolvedValue();
    jest.spyOn(<any> process, 'on').mockImplementation();
  });

  afterEach(() => {
    hdtGenerate.mockRestore();
  });

  function expectHdtConversion(forceOverwriteGenerated: boolean, options: IHdtConverterOptions = {}): void {
    expect(hdtGenerate).toHaveBeenCalledTimes(1);
    const converter: HdtConverter = hdtGenerate.mock.contexts[0];
    expect(converter.context).toBe(context);
    expect(converter.forceOverwriteGenerated).toBe(forceOverwriteGenerated);
    expect(converter.scope).toBe('watdiv');
    expect(converter.options).toEqual(options);
  }

  describe('constructor', () => {
    function createExperiment(
      queryRunnerRecordTimestamps?: string,
      hdtThreads?: number,
      hdtMemoryBudget?: string,
      compressDataset?: boolean,
    ): ExperimentWatDiv {
      return new ExperimentWatDiv(
        1,
        5,
        1,
        true,
        hookSparqlEndpoint,
        'http://localhost:3001/sparql',
        undefined,
        3,
        1,
        0,
        1_000,
        {},
        600,
        queryRunnerRecordTimestamps,
        hdtThreads,
        hdtMemoryBudget,
        compressDataset,
      );
    }

    it('should record all result timestamps by default', () => {
      expect(experiment.queryRunnerRecordTimestamps).toBe('all');
    });

    it.each([ 'all', 'first', 'none' ])('should accept recording %s result timestamps', (value) => {
      expect(createExperiment(value).queryRunnerRecordTimestamps).toBe(value);
    });

    it('should throw on an invalid value for recording result timestamps', () => {
      expect(() => createExperiment('some')).toThrow(`Invalid queryRunnerRecordTimestamps 'some', must be one of all, first, none`);
    });

    it('should use the default HDT conversion options', () => {
      expect(experiment.hdtOptions).toEqual({});
    });

    it('should pass HDT conversion options to the converter', async() => {
      await createExperiment(undefined, 4, '2G').prepare(context, false);

      expectHdtConversion(false, { threads: 4, memoryBudget: '2G' });
    });

    it('should not compress the dataset by default', () => {
      expect(experiment.compressDataset).toBe(false);
    });

    it('should generate a compressed dataset, and convert it to HDT', async() => {
      await createExperiment(undefined, 4, '2G', true).prepare(context, false);

      expect(context.docker.containerCreator.start).toHaveBeenCalledWith({
        imageName: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
        entrypoint: [ '/bin/bash', '-c', ExperimentWatDiv.SCRIPT_WATDIV_COMPRESSED, 'watdiv' ],
        cmdArgs: [ '1', '5', '1' ],
        hostConfig: {
          Binds: [
            `${context.experimentPaths.generated}:/output`,
          ],
        },
        logFilePath: Path.join(context.experimentPaths.output, 'logs', 'watdiv-generation.txt'),
      });
      expectHdtConversion(false, { threads: 4, memoryBudget: '2G', dataset: 'dataset.nt.gz' });
    });

    it('should skip generating a compressed dataset that exists', async() => {
      files[Path.join(context.experimentPaths.generated, 'dataset.nt.gz')] = true;

      await createExperiment(undefined, undefined, undefined, true).prepare(context, false);

      expect(context.docker.containerCreator.start).not.toHaveBeenCalled();
    });

    it('should generate a compressed dataset if only an uncompressed one exists', async() => {
      files[Path.join(context.experimentPaths.generated, 'dataset.nt')] = true;

      await createExperiment(undefined, undefined, undefined, true).prepare(context, false);

      expect(context.docker.containerCreator.start).toHaveBeenCalledTimes(1);
    });

    it('should throw on an invalid number of HDT threads', () => {
      expect(() => createExperiment(undefined, 0)).toThrow('Invalid HDT threads 0, must be a positive integer');
    });

    it('should throw on an invalid HDT memory budget', () => {
      expect(() => createExperiment(undefined, undefined, 'lots'))
        .toThrow(`Invalid HDT memory budget 'lots', must be a positive number of bytes, such as 512M or 4G`);
    });
  });

  describe('prepare', () => {
    it('should prepare the experiment', async() => {
      await experiment.prepare(context, false);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, false);
      expectHdtConversion(false);

      expect(context.docker.imagePuller.pull).toHaveBeenCalledTimes(1);
      expect(context.docker.imagePuller.pull).toHaveBeenCalledWith({
        repoTag: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
      });

      expect(context.docker.containerCreator.start).toHaveBeenCalledTimes(1);
      expect(context.docker.containerCreator.start).toHaveBeenCalledWith({
        imageName: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
        cmdArgs: [ '-s', '1', '-q', '5', '-r', '1' ],
        hostConfig: {
          Binds: [
            `${context.experimentPaths.generated}:/output`,
          ],
        },
        logFilePath: Path.join(context.experimentPaths.output, 'logs', 'watdiv-generation.txt'),
      });

      expect(dirsOut).toEqual({
        'CWD/output/logs': true,
      });
    });

    it('should prepare the experiment if files already exist', async() => {
      files[Path.join(context.experimentPaths.generated, 'dataset.nt')] = true;
      files[Path.join(context.experimentPaths.generated, 'dataset.hdt')] = true;

      await experiment.prepare(context, false);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, false);
      expectHdtConversion(false);

      expect(context.docker.imagePuller.pull).toHaveBeenCalledTimes(0);

      expect(context.docker.containerCreator.start).toHaveBeenCalledTimes(0);

      expect(dirsOut).toEqual({
        'CWD/output/logs': true,
      });
    });

    it('should forcefully prepare the experiment', async() => {
      await experiment.prepare(context, true);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, true);
      expectHdtConversion(true);

      expect(context.docker.imagePuller.pull).toHaveBeenCalledTimes(1);
      expect(context.docker.imagePuller.pull).toHaveBeenCalledWith({
        repoTag: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
      });

      expect(context.docker.containerCreator.start).toHaveBeenCalledTimes(1);
      expect(context.docker.containerCreator.start).toHaveBeenCalledWith({
        imageName: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
        cmdArgs: [ '-s', '1', '-q', '5', '-r', '1' ],
        hostConfig: {
          Binds: [
            `${context.experimentPaths.generated}:/output`,
          ],
        },
        logFilePath: Path.join(context.experimentPaths.output, 'logs', 'watdiv-generation.txt'),
      });

      expect(dirsOut).toEqual({
        'CWD/output/logs': true,
      });
    });

    it('should forcefully prepare the experiment if files already exist', async() => {
      files[Path.join(context.experimentPaths.generated, 'dataset.nt')] = true;
      files[Path.join(context.experimentPaths.generated, 'dataset.hdt')] = true;

      await experiment.prepare(context, true);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, true);
      expectHdtConversion(true);

      expect(context.docker.imagePuller.pull).toHaveBeenCalledTimes(1);
      expect(context.docker.imagePuller.pull).toHaveBeenCalledWith({
        repoTag: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
      });

      expect(context.docker.containerCreator.start).toHaveBeenCalledTimes(1);
      expect(context.docker.containerCreator.start).toHaveBeenCalledWith({
        imageName: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
        cmdArgs: [ '-s', '1', '-q', '5', '-r', '1' ],
        hostConfig: {
          Binds: [
            `${context.experimentPaths.generated}:/output`,
          ],
        },
        logFilePath: Path.join(context.experimentPaths.output, 'logs', 'watdiv-generation.txt'),
      });

      expect(dirsOut).toEqual({
        'CWD/output/logs': true,
      });
    });

    it('should prepare the experiment without HDT', async() => {
      experiment = new ExperimentWatDiv(
        1,
        5,
        1,
        false,
        hookSparqlEndpoint,
        'http://localhost:3001/sparql',
        'http://localhost:3001/sparql',
        3,
        1,
        0,
        1_000,
        {},
        600,
      );

      await experiment.prepare(context, false);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, false);
      expect(hdtGenerate).not.toHaveBeenCalled();

      expect(context.docker.imagePuller.pull).toHaveBeenCalledTimes(1);
      expect(context.docker.imagePuller.pull).toHaveBeenCalledWith({
        repoTag: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
      });

      expect(context.docker.containerCreator.start).toHaveBeenCalledTimes(1);
      expect(context.docker.containerCreator.start).toHaveBeenCalledWith({
        imageName: ExperimentWatDiv.DOCKER_IMAGE_WATDIV,
        cmdArgs: [ '-s', '1', '-q', '5', '-r', '1' ],
        hostConfig: {
          Binds: [
            `${context.experimentPaths.generated}:/output`,
          ],
        },
        logFilePath: Path.join(context.experimentPaths.output, 'logs', 'watdiv-generation.txt'),
      });

      expect(dirsOut).toEqual({
        'CWD/output/logs': true,
      });
    });
  });

  describe('run', () => {
    beforeEach(() => {
      jest.spyOn(experiment.httpAvailabilityLatch, 'sleepUntilAvailable').mockResolvedValue();
    });

    it('should record the load time before running any queries', async() => {
      sparqlBenchmarkRun = jest.fn(async({ onStart, onStop }: any) => {
        expect(filesOut[Path.join(context.experimentPaths.output, 'logs', 'load-time.csv')]).toBe(true);
        await onStart();
        await onStop();
        return { aggregateResults: {}};
      });

      await experiment.run(context);

      expect(experiment.httpAvailabilityLatch.sleepUntilAvailable)
        .toHaveBeenCalledWith(context, 'http://localhost:3001/sparql');
      expect(sparqlBenchmarkRun).toHaveBeenCalledTimes(1);
    });

    it('should run the experiment', async() => {
      await experiment.run(context);

      expect(hookSparqlEndpoint.start).toHaveBeenCalledWith(context);
      expect(endpointHandler.startCollectingStats).toHaveBeenCalledWith();
      expect(sparqlBenchmarkRun).toHaveBeenCalledWith(expect.anything());
      expect(endpointHandler.close).toHaveBeenCalledWith();
      expect(endpointHandlerStopCollectingStats).toHaveBeenCalledWith();

      expect(resultSerializerSerialize).toHaveBeenCalledWith(
        Path.normalize('CWD/output/query-times.csv'),
        {},
      );
      expect(resultSerializerRawSerialize).toHaveBeenCalledWith(
        Path.normalize('CWD/output/query-results-raw.json'),
        {},
      );

      expect(dirsOut).toEqual({
        'CWD/output': true,
      });

      expect(SparqlBenchmarkRunner).toHaveBeenCalledWith(expect.objectContaining({
        recoveryQuery: 'ASK { ?s ?p ?o }',
        recordTimestamps: 'all',
        querySets: {
          C1: 'path/C1',
          C2: 'path/C2',
          C3: 'path/C3',
        },
      }));
    });

    it('should pass which result timestamps to record to the query runner', async() => {
      experiment = new ExperimentWatDiv(
        1,
        5,
        1,
        true,
        hookSparqlEndpoint,
        'http://localhost:3001/sparql',
        undefined,
        3,
        1,
        0,
        1_000,
        {},
        600,
        'first',
      );
      jest.spyOn(experiment.httpAvailabilityLatch, 'sleepUntilAvailable').mockResolvedValue();

      await experiment.run(context);

      expect(SparqlBenchmarkRunner).toHaveBeenCalledWith(expect.objectContaining({
        recordTimestamps: 'first',
      }));
    });

    it('should not create an output dir if it already exists', async() => {
      files['CWD/output'] = true;
      await experiment.run(context);

      expect(dirsOut).toEqual({});
    });

    it('should not serialize raw results if the runner does not produce them', async() => {
      sparqlBenchmarkRun = jest.fn(async({ onStart, onStop }: any) => {
        await onStart();
        await onStop();
        return { aggregateResults: {}};
      });

      await experiment.run(context);

      expect(resultSerializerSerialize).toHaveBeenCalledWith(
        Path.normalize('CWD/output/query-times.csv'),
        {},
      );
      expect(resultSerializerRawSerialize).not.toHaveBeenCalled();
    });

    it('should gracefully close services on SIGINT', async() => {
      jest.spyOn(<any> process, 'on').mockImplementation((event, cb) => {
        if (event === 'SIGINT') {
          (<() => void> cb)();
        }
      });

      await experiment.run(context);

      expect(hookSparqlEndpoint.start).toHaveBeenCalledWith(context);
      expect(endpointHandler.close).toHaveBeenCalledWith();
    });

    it('should run the experiment with breakpoint', async() => {
      let breakpointBarrierResolver: any;
      const breakpointBarrier: any = () => new Promise((resolve) => {
        breakpointBarrierResolver = resolve;
      });
      const experimentEnd = experiment.run({ ...context, breakpointBarrier });

      await new Promise(setImmediate);

      expect(hookSparqlEndpoint.start).toHaveBeenCalledWith(expect.anything());
      expect(endpointHandler.startCollectingStats).toHaveBeenCalledWith();
      expect(sparqlBenchmarkRun).toHaveBeenCalledWith(expect.anything());
      expect(endpointHandler.close).not.toHaveBeenCalled();

      breakpointBarrierResolver();
      await experimentEnd;

      expect(endpointHandler.close).toHaveBeenCalledWith();
      expect(endpointHandlerStopCollectingStats).toHaveBeenCalledWith();

      expect(dirsOut).toEqual({
        'CWD/output': true,
      });
    });

    it('should run the experiment with breakpoint and termination handler', async() => {
      let breakpointBarrierResolver: any;
      const breakpointBarrier: any = () => new Promise((resolve) => {
        breakpointBarrierResolver = resolve;
      });
      const experimentEnd = experiment.run({ ...context, breakpointBarrier });

      await new Promise(setImmediate);

      expect(hookSparqlEndpoint.start).toHaveBeenCalledWith(expect.anything());
      expect(endpointHandler.startCollectingStats).toHaveBeenCalledWith();
      expect(sparqlBenchmarkRun).toHaveBeenCalledWith(expect.anything());
      expect(endpointHandler.close).not.toHaveBeenCalled();

      const termHandler = jest.mocked(endpointHandler.addTerminationHandler).mock.calls[0][0];
      termHandler('myProcess');

      expect(context.closeExperiment).toHaveBeenCalledTimes(1);

      breakpointBarrierResolver();
      await experimentEnd;

      expect(endpointHandler.close).toHaveBeenCalledWith();
      expect(endpointHandlerStopCollectingStats).toHaveBeenCalledWith();

      expect(dirsOut).toEqual({
        'CWD/output': true,
      });
    });

    it('should run the experiment with query filter', async() => {
      await experiment.run({ ...context, filter: 'C1' });

      expect(hookSparqlEndpoint.start).toHaveBeenCalledWith({ ...context, filter: 'C1' });
      expect(endpointHandler.startCollectingStats).toHaveBeenCalledWith();
      expect(sparqlBenchmarkRun).toHaveBeenCalledWith(expect.anything());
      expect(endpointHandler.close).toHaveBeenCalledWith();
      expect(endpointHandlerStopCollectingStats).toHaveBeenCalledWith();

      expect(resultSerializerSerialize).toHaveBeenCalledWith(
        Path.normalize('CWD/output/query-times.csv'),
        {},
      );
      expect(resultSerializerRawSerialize).toHaveBeenCalledWith(
        Path.normalize('CWD/output/query-results-raw.json'),
        {},
      );

      expect(dirsOut).toEqual({
        'CWD/output': true,
      });

      expect(SparqlBenchmarkRunner).toHaveBeenCalledWith(expect.objectContaining({
        querySets: { C1: 'path/C1' },
      }));
    });
  });

  describe('clean', () => {
    it('should clean without targets', async() => {
      await experiment.clean(context, {});

      expect(hookSparqlEndpoint.clean).toHaveBeenCalledWith(context, {});
    });
  });
});
