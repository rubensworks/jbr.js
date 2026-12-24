import type { IExperimentPaths } from 'jbr';
import { createExperimentPaths } from 'jbr';
import { ExperimentFedShop } from '../lib/ExperimentFedShop';
import { ExperimentHandlerFedShop } from '../lib/ExperimentHandlerFedShop';

describe('ExperimentHandlerFedShop', () => {
  let handler: ExperimentHandlerFedShop;
  let experimentPaths: IExperimentPaths;
  beforeEach(() => {
    handler = new ExperimentHandlerFedShop();
    experimentPaths = createExperimentPaths('dir');
  });

  describe('exposes public fields', () => {
    it('should expose an id', () => {
      expect(handler.id).toBe('fedshop');
    });

    it('should expose an experimentClassName', () => {
      expect(handler.experimentClassName).toBe('ExperimentFedShop');
    });
  });

  describe('getDefaultParams', () => {
    it('should return all queries of the first batch', () => {
      expect(handler.getDefaultParams(experimentPaths)).toEqual({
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
      });
    });
  });

  describe('getHookNames', () => {
    it('should return the federation engine and the sources', () => {
      expect(handler.getHookNames()).toEqual([ 'hookSparqlEndpoint', 'hookSparqlEndpointSources' ]);
    });
  });

  describe('init', () => {
    it('should do nothing', async() => {
      await handler.init(experimentPaths, <any> {});
    });
  });
});
