import type { IExperimentPaths } from 'jbr';
import { ExperimentHandler } from 'jbr';
import { ExperimentSparqloscope } from './ExperimentSparqloscope';

/**
 * An experiment handler for Sparqloscope.
 */
export class ExperimentHandlerSparqloscope extends ExperimentHandler<ExperimentSparqloscope> {
  public constructor() {
    super('sparqloscope', ExperimentSparqloscope.name);
  }

  public getDefaultParams(_experimentPaths: IExperimentPaths): Record<string, any> {
    return {
      dataset: 'https://drops.dagstuhl.de/storage/artifacts/dblp/rdf/2025/dblp-2025-04-01.nt.gz',
      sampleRate: 1,
      sampleHops: 2,
      sampleSeed: 'sparqloscope-sample-v1',
      generatorMemory: '10G',

      endpointUrl: 'http://localhost:3001/sparql',
      endpointUrlExternal: 'http://localhost:3001/sparql',
      queryRunnerReplication: 3,
      queryRunnerWarmupRounds: 1,
      queryRunnerRequestDelay: 0,
      queryRunnerEndpointAvailabilityCheckTimeout: 1_000,
      queryRunnerUrlParams: {},
      queryRunnerRecordTimestamps: 'first',
    };
  }

  public getHookNames(): string[] {
    return [ 'hookSparqlEndpoint' ];
  }

  public async init(_experimentPaths: IExperimentPaths, _experiment: ExperimentSparqloscope): Promise<void> {
    // Do nothing
  }
}
