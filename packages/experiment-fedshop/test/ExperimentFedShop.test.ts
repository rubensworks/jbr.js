import * as os from 'node:os';
import * as Path from 'node:path';
import { Readable } from 'node:stream';
import * as fs from 'fs-extra';
import type { Hook, ITaskContext, ProcessHandler } from 'jbr';
import { createExperimentPaths, startHooks, ZenodoArchive } from 'jbr';
import { QueryLoaderFile, SparqlBenchmarkRunner } from 'sparql-benchmark-runner';
import { TestLogger } from '../../jbr/test/TestLogger';
import { ExperimentFedShop } from '../lib/ExperimentFedShop';

let zenodoFiles: Record<string, Record<string, string>>;
jest.mock<any>('jbr', () => {
  const actual = jest.requireActual('jbr');
  return {
    ...actual,
    startHooks: jest.fn(actual.startHooks),
    ZenodoArchive: jest.fn().mockImplementation((_record: string, name: string) => ({
      async readEntries(handler: (entry: any, openReadStream: () => Promise<Readable>) => Promise<void>) {
        for (const [ fileName, contents ] of Object.entries(zenodoFiles[name])) {
          const openReadStream = async(): Promise<Readable> => Readable.from([ Buffer.from(contents) ]);
          await handler({ fileName, compressedSize: contents.length }, openReadStream);
        }
      },
    })),
  };
});

let sparqlBenchmarkRun: any;
let resultSerializerSerialize: any;
let resultSerializerRawSerialize: any;
jest.mock<any>('sparql-benchmark-runner', () => ({
  SparqlBenchmarkRunner: jest.fn().mockImplementation((options: any) => {
    options.logger('Test logger');
    return { runWithRawResults: sparqlBenchmarkRun };
  }),
  QueryLoaderFile: jest.fn().mockImplementation(() => ({
    loadQueries: jest.fn().mockResolvedValue({ q01: [ 'Q1' ], q02: [ 'Q2' ]}),
  })),
  ResultSerializerCsv: jest.fn().mockImplementation(() => ({
    serialize: resultSerializerSerialize,
  })),
  ResultSerializerRaw: jest.fn().mockImplementation(() => ({
    serialize: resultSerializerRawSerialize,
  })),
}));

function createHook(processHandler?: ProcessHandler): Hook {
  return {
    prepare: jest.fn(),
    start: jest.fn(async() => processHandler!),
    clean: jest.fn(),
  };
}

function createProcessHandler(order: string[], name: string): ProcessHandler {
  return <any> {
    close: jest.fn(async() => {
      order.push(`close ${name}`);
    }),
    join: jest.fn(),
    startCollectingStats: jest.fn(async() => () => order.push(`stop stats ${name}`)),
    addTerminationHandler: jest.fn(),
    removeTerminationHandler: jest.fn(),
  };
}

function memberQuads(member: string): string {
  const quad = `<http://www.${member}.fr/s>\t<ex:p>\t"${member}"\t<http://www.${member}.fr/> .\n`;
  return `${quad}${quad}`;
}

describe('ExperimentFedShop', () => {
  let directory: string;
  let context: ITaskContext;
  let hookSparqlEndpoint: Hook;
  let hookSources: Hook[];

  function createExperiment(options: { queries?: string[]; queryInstances?: number } = {}): ExperimentFedShop {
    return new ExperimentFedShop(
      '123',
      0,
      options.queries ?? [ 'q01', 'q02' ],
      options.queryInstances ?? 2,
      hookSparqlEndpoint,
      hookSources,
      'http://localhost:3001/sparql',
      undefined,
      undefined,
      1,
      3,
      1,
      0,
      1_000,
      {},
      undefined,
      undefined,
    );
  }

  function generated(file: string): string {
    return Path.join(directory, 'generated', file);
  }

  function logged(message: string): boolean {
    return (<jest.Mock> (<any> context.logger).info).mock.calls.some(call => call[0] === message);
  }

  beforeEach(async() => {
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'jbr-fedshop-'));
    context = {
      cwd: directory,
      experimentPaths: createExperimentPaths(directory),
      experimentName: 'EXP',
      mainModulePath: 'MMP',
      verbose: true,
      closeExperiment: jest.fn(),
      cleanupHandlers: [],
      logger: <any> new TestLogger(),
      docker: <any> {},
    };
    hookSparqlEndpoint = createHook();
    hookSources = [ createHook(), createHook() ];
    zenodoFiles = {
      'fedshop_dataset.zip': {
        ...Object.fromEntries(ExperimentFedShop.getMembers(0)
          .map(member => [ `dataset/${member}.nq`, memberQuads(member) ])),
        'dataset/vendor10.nq': memberQuads('vendor10'),
        'dataset/vendor0.yaml': 'configuration',
      },
      'gen-model.zip': {
        'benchmark/generation/metrics.csv': 'metrics',
        'benchmark/generation/q01/instance_0/injected.sparql': 'SELECT * WHERE {\n\n  ?s ?p ?o\n}\n',
        'benchmark/generation/q01/instance_0/provenance.sparql': 'SELECT * WHERE { ?s ?p ?o }',
        'benchmark/generation/q01/instance_0/batch_0/results.csv': 's\nex:1\n',
        'benchmark/generation/q01/instance_0/batch_1/results.csv': 's\nex:2\n',
        'benchmark/generation/q01/instance_1/injected.sparql': 'SELECT ?s WHERE { ?s ?p ?o }',
        'benchmark/generation/q01/instance_1/batch_0/results.csv': 's\n',
        'benchmark/generation/q01/instance_2/injected.sparql': 'SELECT ?o WHERE { ?s ?p ?o }',
        'benchmark/generation/q01/instance_2/batch_0/results.csv': 'o\n',
        'benchmark/generation/q02/instance_0/injected.sparql': 'ASK { ?s ?p ?o }',
        'benchmark/generation/q02/instance_0/batch_0/results.csv': 'ASK\ntrue\n',
        'benchmark/generation/q02/instance_1/injected.sparql': 'ASK { ?s ?p <ex:o> }',
        'benchmark/generation/q02/instance_1/batch_0/results.csv': 'ASK\nfalse\n',
        'benchmark/generation/q03/instance_0/injected.sparql': 'ASK { ?s ?p ?o }',
        'benchmark/generation/q03/instance_0/batch_0/results.csv': 'ASK\ntrue\n',
      },
    };
    jest.clearAllMocks();
  });

  afterEach(async() => {
    await fs.remove(directory);
  });

  describe('constructor', () => {
    it('defaults the external endpoint URL and source URLs', () => {
      const experiment = createExperiment();
      expect(experiment.endpointUrlExternal).toBe('http://localhost:3001/sparql');
      expect(experiment.sourceUrlsExternal).toEqual([]);
    });
  });

  describe('getMembers', () => {
    it('returns 10 vendors and 10 rating sites per batch', () => {
      expect(ExperimentFedShop.getMembers(0)).toEqual([
        'vendor0',
        'vendor1',
        'vendor2',
        'vendor3',
        'vendor4',
        'vendor5',
        'vendor6',
        'vendor7',
        'vendor8',
        'vendor9',
        'ratingsite0',
        'ratingsite1',
        'ratingsite2',
        'ratingsite3',
        'ratingsite4',
        'ratingsite5',
        'ratingsite6',
        'ratingsite7',
        'ratingsite8',
        'ratingsite9',
      ]);
      const members = ExperimentFedShop.getMembers(9);
      expect(members).toHaveLength(200);
      expect(members[99]).toBe('vendor99');
      expect(members[199]).toBe('ratingsite99');
    });
  });

  describe('prepare', () => {
    it('writes the members of the batch, the queries, the expected results, and the manifest', async() => {
      await createExperiment().prepare(context, false);

      expect(hookSparqlEndpoint.prepare).toHaveBeenCalledWith(context, false);
      expect(hookSources[0].prepare).toHaveBeenCalledWith(context, false);
      expect(hookSources[1].prepare).toHaveBeenCalledWith(context, false);
      await expect(fs.pathExists(Path.join(directory, 'output', 'logs'))).resolves.toBe(true);
      expect(ZenodoArchive).toHaveBeenCalledWith('123', 'fedshop_dataset.zip');
      expect(ZenodoArchive).toHaveBeenCalledWith('123', 'gen-model.zip', undefined, 128 * 1024 * 1024);

      await expect(fs.readdir(generated('datasets'))).resolves
        .toEqual(ExperimentFedShop.getMembers(0).map(member => `${member}.nt`).sort());
      await expect(fs.readFile(generated('datasets/vendor3.nt'), 'utf8')).resolves
        .toBe('<http://www.vendor3.fr/s> <ex:p> "vendor3" .\n');
      expect(logged('  Wrote 1 distinct triples of vendor3')).toBe(true);

      await expect(fs.readdir(generated('queries'))).resolves.toEqual([ 'q01.sparql', 'q02.sparql' ]);
      await expect(fs.readFile(generated('queries/q01.sparql'), 'utf8')).resolves
        .toBe('SELECT * WHERE {\n  ?s ?p ?o\n}\n\nSELECT ?s WHERE { ?s ?p ?o }\n');
      await expect(fs.readFile(generated('queries/q02.sparql'), 'utf8')).resolves
        .toBe('ASK { ?s ?p ?o }\n\nASK { ?s ?p <ex:o> }\n');
      await expect(fs.readdir(generated('results/q01'))).resolves.toEqual([ '0.csv', '1.csv' ]);
      await expect(fs.readFile(generated('results/q01/0.csv'), 'utf8')).resolves.toBe('s\nex:1\n');
      await expect(fs.readFile(generated('results/q02/1.csv'), 'utf8')).resolves.toBe('ASK\nfalse\n');

      await expect(fs.readJson(generated('manifest.json'))).resolves.toEqual({
        source: 'https://zenodo.org/records/123',
        batch: 0,
        members: ExperimentFedShop.getMembers(0),
        queries: [ 'q01', 'q02' ],
        queryInstances: 2,
      });
    });

    it('skips if the generated files match the parameters', async() => {
      await createExperiment().prepare(context, false);
      jest.clearAllMocks();
      await createExperiment().prepare(context, false);
      expect(ZenodoArchive).not.toHaveBeenCalled();
      expect(logged('  Skipped')).toBe(true);
    });

    it('prepares again if the parameters changed, and reuses existing members', async() => {
      await createExperiment().prepare(context, false);
      jest.clearAllMocks();
      await createExperiment({ queries: [ 'q01' ], queryInstances: 1 }).prepare(context, false);

      expect(logged('  vendor3 already exists')).toBe(true);
      await expect(fs.readdir(generated('queries'))).resolves.toEqual([ 'q01.sparql' ]);
      await expect(fs.readFile(generated('queries/q01.sparql'), 'utf8')).resolves
        .toBe('SELECT * WHERE {\n  ?s ?p ?o\n}\n');
      await expect(fs.readdir(generated('results'))).resolves.toEqual([ 'q01' ]);
      await expect(fs.readdir(generated('results/q01'))).resolves.toEqual([ '0.csv' ]);
      await expect(fs.readJson(generated('manifest.json'))).resolves
        .toMatchObject({ queries: [ 'q01' ], queryInstances: 1 });
    });

    it('prepares again if a generated file is missing', async() => {
      await createExperiment().prepare(context, false);
      await fs.remove(generated('datasets/ratingsite5.nt'));
      jest.clearAllMocks();
      await createExperiment().prepare(context, false);

      expect(logged('  Downloading ratingsite5 (0 MiB)')).toBe(true);
      expect(logged('  vendor3 already exists')).toBe(true);
      await expect(fs.pathExists(generated('datasets/ratingsite5.nt'))).resolves.toBe(true);
    });

    it('regenerates existing members if forced', async() => {
      await createExperiment().prepare(context, true);
      jest.clearAllMocks();
      await createExperiment().prepare(context, true);

      expect(ZenodoArchive).toHaveBeenCalledTimes(2);
      expect(logged('  Downloading vendor3 (0 MiB)')).toBe(true);
      expect(logged('  vendor3 already exists')).toBe(false);
    });

    it('fails if the archive does not contain all members of the batch', async() => {
      delete zenodoFiles['fedshop_dataset.zip']['dataset/vendor9.nq'];
      delete zenodoFiles['fedshop_dataset.zip']['dataset/ratingsite9.nq'];
      await expect(createExperiment().prepare(context, false)).rejects
        .toThrow('The FedShop archive does not contain the federation members vendor9, ratingsite9');
      await expect(fs.pathExists(generated('manifest.json'))).resolves.toBe(false);
    });

    it('fails if the archive does not contain an instance', async() => {
      delete zenodoFiles['gen-model.zip']['benchmark/generation/q02/instance_1/injected.sparql'];
      await expect(createExperiment().prepare(context, false)).rejects
        .toThrow('The FedShop archive does not contain instance 1 of q02 for batch 0');
      await expect(fs.pathExists(generated('manifest.json'))).resolves.toBe(false);
    });

    it('fails if the archive does not contain the expected results of an instance', async() => {
      delete zenodoFiles['gen-model.zip']['benchmark/generation/q01/instance_1/batch_0/results.csv'];
      await expect(createExperiment().prepare(context, false)).rejects
        .toThrow('The FedShop archive does not contain instance 1 of q01 for batch 0');
    });
  });

  describe('run', () => {
    let order: string[];
    let experiment: ExperimentFedShop;

    beforeEach(() => {
      order = [];
      hookSparqlEndpoint = createHook(createProcessHandler(order, 'engine'));
      hookSources = [ createHook(createProcessHandler(order, 'A')), createHook(createProcessHandler(order, 'B')) ];
      experiment = new ExperimentFedShop('123', 0, [ 'q01', 'q02' ], 2, hookSparqlEndpoint, hookSources, 'http://localhost:3001/sparql', 'http://localhost:3001/', [ 'http://localhost:4001/sparql', 'http://localhost:4002/sparql' ], 2, 3, 1, 0, 1_000, { a: 'b' }, 30, 'http://localhost:8475/');
      jest.spyOn(experiment.httpAvailabilityLatch, 'sleepUntilAvailable')
        .mockImplementation(async(_context, url) => {
          order.push(`wait ${url}`);
        });
      sparqlBenchmarkRun = jest.fn(async({ onStart, onStop }) => {
        await onStart();
        await onStop();
        return { aggregateResults: 'AGGREGATE', rawResults: 'RAW' };
      });
      resultSerializerSerialize = jest.fn();
      resultSerializerRawSerialize = jest.fn();
    });

    it('starts the sources with the concurrency, and the federation engine, and runs the queries', async() => {
      const breakpointBarrier = jest.fn(async() => {
        order.push('breakpoint');
      });
      await experiment.run(<any> { ...context, filter: '^q02', breakpointBarrier });

      expect(startHooks).toHaveBeenCalledWith(expect.anything(), [
        { hook: hookSources[0], availabilityUrl: 'http://localhost:4001/sparql' },
        { hook: hookSources[1], availabilityUrl: 'http://localhost:4002/sparql' },
      ], experiment.httpAvailabilityLatch, 2);
      expect(order).toEqual([
        'wait http://localhost:4001/sparql',
        'wait http://localhost:4002/sparql',
        'wait http://localhost:3001/',
        'breakpoint',
        'stop stats A',
        'stop stats B',
        'stop stats engine',
        'close engine',
        'close B',
        'close A',
      ]);
      await expect(fs.readFile(Path.join(directory, 'output', 'logs', 'load-time.csv'), 'utf8')).resolves
        .toMatch(/^time\n\d+$/u);
      expect(QueryLoaderFile).toHaveBeenCalledWith({
        path: generated('queries'),
        extensions: [ '.sparql' ],
      });
      expect(SparqlBenchmarkRunner).toHaveBeenCalledWith(expect.objectContaining({
        endpoint: 'http://localhost:3001/sparql',
        endpointUpCheck: 'http://localhost:3001/',
        querySets: { q02: [ 'Q2' ]},
        replication: 3,
        warmup: 1,
        additionalUrlParams: new URLSearchParams({ a: 'b' }),
        timeout: 30,
        recoveryQuery: 'ASK { ?s ?p ?o }',
        countersUrl: 'http://localhost:8475/',
      }));
      expect(resultSerializerSerialize)
        .toHaveBeenCalledWith(Path.join(directory, 'output', 'query-times.csv'), 'AGGREGATE');
      expect(resultSerializerRawSerialize)
        .toHaveBeenCalledWith(Path.join(directory, 'output', 'query-results-raw.json'), 'RAW');
    });

    it('creates the output directory, and handles missing raw results', async() => {
      sparqlBenchmarkRun = jest.fn(async({ onStart, onStop }) => {
        await onStart();
        await onStop();
        return { aggregateResults: 'AGGREGATE' };
      });
      await experiment.run(<any> context);
      await expect(fs.pathExists(Path.join(directory, 'output', 'logs', 'load-time.csv'))).resolves.toBe(true);
      expect(resultSerializerRawSerialize).not.toHaveBeenCalled();
      expect(SparqlBenchmarkRunner)
        .toHaveBeenCalledWith(expect.objectContaining({ querySets: { q01: [ 'Q1' ], q02: [ 'Q2' ]}}));
    });
  });

  describe('clean', () => {
    it('cleans all hooks', async() => {
      await createExperiment().clean(context, { docker: true });
      expect(hookSparqlEndpoint.clean).toHaveBeenCalledWith(context, { docker: true });
      expect(hookSources[0].clean).toHaveBeenCalledWith(context, { docker: true });
      expect(hookSources[1].clean).toHaveBeenCalledWith(context, { docker: true });
    });
  });
});
