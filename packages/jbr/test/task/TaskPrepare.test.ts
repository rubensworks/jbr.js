import * as Path from 'node:path';
import { createExperimentPaths } from '../../lib/cli/CliHelpers';
import type { Experiment } from '../../lib/experiment/Experiment';
import type { ExperimentLoader } from '../../lib/task/ExperimentLoader';
import type { ITaskContext } from '../../lib/task/ITaskContext';
import { TaskPrepare } from '../../lib/task/TaskPrepare';
import { TestLogger } from '../TestLogger';

let experimentLoader: ExperimentLoader;
jest.mock<typeof import('../../lib/task/ExperimentLoader')>('../../lib/task/ExperimentLoader', () => ({
  ExperimentLoader: {
    ...jest.requireActual('../../lib/task/ExperimentLoader').ExperimentLoader,
    build: jest.fn(() => experimentLoader),
    getDefaultExperimentIri: () => 'IRI',
    getPreparedMarkerPath: jest.requireActual('../../lib/task/ExperimentLoader').ExperimentLoader.getPreparedMarkerPath,
  },
}));

let files: Record<string, string | boolean> = {};
let filesUnlinked: Record<string, boolean> = {};
let calls: string[] = [];
jest.mock<any>('fs-extra', () => ({
  ...jest.requireActual('fs-extra'),
  async ensureDir(dirPath: string) {
    calls.push(`ensureDir ${dirPath}`);
  },
  async pathExists(filePath: string) {
    return filePath in files;
  },
  async unlink(filePath: string) {
    filesUnlinked[filePath] = true;
    delete files[filePath];
  },
  async writeFile(filePath: string, data: string) {
    files[filePath] = data;
  },
}));

describe('TaskPrepare', () => {
  let context: ITaskContext;
  let task: TaskPrepare;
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
    task = new TaskPrepare(
      context,
      false,
      undefined,
    );

    experiment = <any> {
      prepare: jest.fn(async() => {
        calls.push('prepare');
      }),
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
    filesUnlinked = {};
    calls = [];
  });

  describe('prepare', () => {
    it('removes containers that an earlier jbr process left behind', async() => {
      jest.mocked(context.docker.containerCreator.removeLeftovers).mockResolvedValue(2);
      await task.prepare();
      expect(context.docker.containerCreator.removeLeftovers).toHaveBeenCalledTimes(1);
      expect(context.logger.info)
        .toHaveBeenCalledWith('Removed 2 container(s) that an earlier jbr process left behind');
    });

    it('prepares an experiment', async() => {
      await task.prepare();
      expect(experiment.prepare)
        .toHaveBeenCalledWith(context, false);

      expect(filesUnlinked[Path.join('CWD', 'generated', '.prepared')]).toBeFalsy();
      expect(files[Path.join('CWD', 'generated', '.prepared')]).toBe('');

      expect(context.logger.info).toHaveBeenCalledTimes(1);
    });

    it('creates the generated directory before preparing an experiment', async() => {
      await task.prepare();
      expect(calls).toEqual([
        `ensureDir ${Path.join('CWD', 'generated')}`,
        'prepare',
        `ensureDir ${Path.join('CWD', 'generated')}`,
      ]);
    });

    it('prepares an experiment forcefully', async() => {
      task = new TaskPrepare(
        context,
        true,
        undefined,
      );

      await task.prepare();
      expect(experiment.prepare)
        .toHaveBeenCalledWith(context, true);

      expect(filesUnlinked[Path.join('CWD', 'generated', '.prepared')]).toBeFalsy();
      expect(files[Path.join('CWD', 'generated', '.prepared')]).toBe('');

      expect(context.logger.info).toHaveBeenCalledTimes(1);
    });

    it('prepares an experiment with an existing marker file', async() => {
      files[Path.join('CWD', 'generated', '.prepared')] = '';

      await task.prepare();
      expect(experiment.prepare)
        .toHaveBeenCalledWith(context, false);

      expect(filesUnlinked[Path.join('CWD', 'generated', '.prepared')]).toBeTruthy();
      expect(files[Path.join('CWD', 'generated', '.prepared')]).toBe('');

      expect(context.logger.info).toHaveBeenCalledTimes(1);
    });

    it('prepares multiple experiments', async() => {
      const experiment1 = <any> {
        prepare: jest.fn(),
      };
      const experiment2 = <any> {
        prepare: jest.fn(),
      };
      const expPaths1 = createExperimentPaths('CWD/1');
      const expPaths2 = createExperimentPaths('CWD/2');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      await task.prepare();
      expect(experiment1.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths1 }, false);
      expect(experiment2.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 }, false);

      expect(filesUnlinked[Path.join('CWD', 'generated', '.prepared')]).toBeFalsy();
      expect(files[Path.join('CWD', 'generated', '.prepared')]).toBe('');

      expect(context.logger.info).toHaveBeenCalledTimes(2);
    });

    it('prepares a single combination in multiple experiments when combination is set', async() => {
      task = new TaskPrepare(context, false, 1);

      const experiment1 = <any> {
        prepare: jest.fn(),
      };
      const experiment2 = <any> {
        prepare: jest.fn(),
      };
      const expPaths1 = createExperimentPaths('CWD/1');
      const expPaths2 = createExperimentPaths('CWD/2');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      await task.prepare();
      expect(experiment1.prepare)
        .not.toHaveBeenCalled();
      expect(experiment2.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 }, false);

      expect(filesUnlinked[Path.join('CWD', 'generated', '.prepared')]).toBeFalsy();
      expect(files[Path.join('CWD', 'generated', '.prepared')]).toBe('');

      expect(context.logger.info).toHaveBeenCalledTimes(1);
    });

    it('prepares multiple experiments with common prepare', async() => {
      const experiment1 = <any> {
        prepare: jest.fn(),
      };
      const experiment2 = <any> {
        prepare: jest.fn(),
      };
      const expPaths1 = createExperimentPaths('CWD1');
      const expPaths2 = createExperimentPaths('CWD1');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          combinationProvider: { commonPrepare: true },
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      await task.prepare();
      expect(experiment1.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths1 }, false);
      expect(experiment2.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 }, false);

      expect(filesUnlinked[Path.join('CWD', 'generated', '.prepared')]).toBeFalsy();
      expect(files[Path.join('CWD', 'generated', '.prepared')]).toBe('');

      expect(context.logger.info).toHaveBeenCalledTimes(2);
    });

    it('forcefully prepares a common generated directory only once', async() => {
      task = new TaskPrepare(context, true, undefined);
      const experiment1 = <any> { prepare: jest.fn() };
      const experiment2 = <any> { prepare: jest.fn() };
      const expPaths1 = createExperimentPaths('CWD1');
      const expPaths2 = createExperimentPaths('CWD1');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      await task.prepare();
      expect(experiment1.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths1 }, true);
      expect(experiment2.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 }, false);
    });

    it('forcefully prepares separate generated directories each', async() => {
      task = new TaskPrepare(context, true, undefined);
      const experiment1 = <any> { prepare: jest.fn() };
      const experiment2 = <any> { prepare: jest.fn() };
      const expPaths1 = createExperimentPaths('CWD/1');
      const expPaths2 = createExperimentPaths('CWD/2');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      await task.prepare();
      expect(experiment1.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths1 }, true);
      expect(experiment2.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 }, true);
    });

    it('forcefully prepares a single combination with a common generated directory', async() => {
      task = new TaskPrepare(context, true, 1);
      const experiment1 = <any> { prepare: jest.fn() };
      const experiment2 = <any> { prepare: jest.fn() };
      const expPaths1 = createExperimentPaths('CWD1');
      const expPaths2 = createExperimentPaths('CWD1');
      jest.spyOn(<any> experimentLoader, 'instantiateExperiments').mockImplementation(() => {
        return {
          experimentPathsArray: [ expPaths1, expPaths2 ],
          experiments: [ experiment1, experiment2 ],
        };
      });

      await task.prepare();
      expect(experiment1.prepare).not.toHaveBeenCalled();
      expect(experiment2.prepare)
        .toHaveBeenCalledWith({ ...context, experimentPaths: expPaths2 }, true);
    });
  });
});
