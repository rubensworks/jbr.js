import * as Path from 'node:path';
import { createExperimentPaths } from '../../lib/cli/CliHelpers';
import type { Experiment } from '../../lib/experiment/Experiment';
import type { ExperimentLoader } from '../../lib/task/ExperimentLoader';
import type { ITaskContext } from '../../lib/task/ITaskContext';
import { TaskRun } from '../../lib/task/TaskRun';
import { TestLogger } from '../TestLogger';

let experimentLoader: ExperimentLoader;
jest.mock<typeof import('../../lib/task/ExperimentLoader')>('../../lib/task/ExperimentLoader', () => ({
  ExperimentLoader: {
    ...jest.requireActual('../../lib/task/ExperimentLoader').ExperimentLoader,
    build: jest.fn(() => experimentLoader),
    getDefaultExperimentIri: () => 'IRI',
    requireExperimentPrepared: jest.requireActual('../../lib/task/ExperimentLoader')
      .ExperimentLoader.requireExperimentPrepared,
  },
}));

let files: Record<string, string | boolean> = {};
jest.mock<typeof import('fs-extra')>('fs-extra', () => ({
  ...jest.requireActual('fs-extra'),
  async pathExists(filePath: string) {
    return filePath in files;
  },
}));

describe('TaskRun', () => {
  let context: ITaskContext;
  let task: TaskRun;
  let experiment: Experiment;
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
      docker: <any> { containerCreator: { removeLeftovers: jest.fn(async() => 0) }},
    };
    task = new TaskRun(context, undefined, undefined);

    experiment = <any> {
      run: jest.fn(),
    };
    experimentLoader = <any> {
      instantiateExperiments: jest.fn(() => {
        return {
          experimentPathsArray: [ createExperimentPaths('CWD') ],
          experiments: [ experiment ],
        };
      }),
    };
    files = {};
  });

  describe('run', () => {
    it('removes containers that an earlier jbr process left behind', async() => {
      files[Path.join('CWD', 'generated', '.prepared')] = true;
      jest.mocked(context.docker.containerCreator.removeLeftovers).mockResolvedValue(2);
      await task.run();
      expect(context.docker.containerCreator.removeLeftovers).toHaveBeenCalledTimes(1);
      expect(context.logger.info)
        .toHaveBeenCalledWith('Removed 2 container(s) that an earlier jbr process left behind');
    });

    it('runs an experiment with an existing marker file', async() => {
      files[Path.join('CWD', 'generated', '.prepared')] = true;
      await task.run();
      expect(experiment.run).toHaveBeenCalledWith(context);

      expect(context.logger.info).toHaveBeenCalledTimes(0);
    });

    it('throws without an existing marker file', async() => {
      await expect(task.run()).rejects.toThrow(`The experiment at 'CWD' has not been prepared successfully yet, invoke 'jbr prepare' first.`);
    });

    it('runs multiple experiments', async() => {
      const experiment1 = <any> {
        run: jest.fn(),
      };
      const experiment2 = <any> {
        run: jest.fn(),
      };
      const expPaths1 = createExperimentPaths('CWD/1');
      const expPaths2 = createExperimentPaths('CWD/2');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      files[Path.join('CWD', 'generated', '.prepared')] = true;
      await task.run();
      expect(experiment1.run).toHaveBeenCalledWith({ ...context, experimentPaths: expPaths1 });
      expect(experiment2.run).toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 });

      expect(context.logger.info).toHaveBeenCalledTimes(2);
    });

    it('runs a single combination in multiple experiments when combination is set', async() => {
      task = new TaskRun(context, 1, undefined);

      const experiment1 = <any> {
        run: jest.fn(),
      };
      const experiment2 = <any> {
        run: jest.fn(),
      };
      const expPaths1 = createExperimentPaths('CWD/1');
      const expPaths2 = createExperimentPaths('CWD/2');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      files[Path.join('CWD', 'generated', '.prepared')] = true;
      await task.run();
      expect(experiment1.run).not.toHaveBeenCalled();
      expect(experiment2.run).toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 });

      expect(context.logger.info).toHaveBeenCalledTimes(1);
    });

    it('runs a single combination when filter is set', async() => {
      task = new TaskRun(context, undefined, 'C1');

      const experiment1 = <any> {
        run: jest.fn(),
      };
      const expPaths1 = createExperimentPaths('CWD');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1 ],
          experiments: [ experiment1 ],
        };
      });

      files[Path.join('CWD', 'generated', '.prepared')] = true;
      await task.run();
      expect(experiment1.run).toHaveBeenCalledWith({ ...context, filter: 'C1' });
    });
  });
});
