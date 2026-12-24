import type { IExperimentPaths } from 'jbr';
import { ExperimentHandler } from 'jbr';
import { ExperimentFedShop } from './ExperimentFedShop';

/**
 * An experiment handler for FedShop.
 */
export class ExperimentHandlerFedShop extends ExperimentHandler<ExperimentFedShop> {
  public constructor() {
    super('fedshop', ExperimentFedShop.name);
  }

  public getDefaultParams(_experimentPaths: IExperimentPaths): Record<string, any> {
    return {
      zenodoRecord: '12204740',
      batch: 0,
      queries: ExperimentFedShop.QUERIES,
      queryInstances: 10,
      endpointUrl: 'http://localhost:3001/sparql',
      endpointUrlExternal: 'http://localhost:3001/sparql',
      sourceUrlsExternal: [],
      sourceStartConcurrency: 1,
      queryRunnerReplication: 3,
      queryRunnerWarmupRounds: 1,
      queryRunnerRequestDelay: 0,
      queryRunnerEndpointAvailabilityCheckTimeout: 1_000,
      queryRunnerUrlParams: {},
    };
  }

  public getHookNames(): string[] {
    return [ 'hookSparqlEndpoint', 'hookSparqlEndpointSources' ];
  }

  public async init(_experimentPaths: IExperimentPaths, _experiment: ExperimentFedShop): Promise<void> {
    // Do nothing
  }
}
