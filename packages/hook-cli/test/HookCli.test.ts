import * as fs from 'node:fs';
import * as Path from 'node:path';
import type { ITaskContext } from 'jbr';
import { CliProcessHandler, createExperimentPaths } from 'jbr';
import { TestLogger } from '../../jbr/test/TestLogger';
import { HookCli } from '../lib/HookCli';

const execSpy = jest.spyOn(require('node:child_process'), 'spawn');

jest.mock<any>('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  createWriteStream: jest.fn(() => ({
    on: jest.fn(),
    once: jest.fn(),
    emit: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
  })),
}));

describe('HookCli', () => {
  let logger: any;
  let context: ITaskContext;
  let hook: HookCli;
  beforeEach(() => {
    jest.clearAllMocks();
    logger = <any> new TestLogger();
    context = {
      cwd: 'CWD',
      experimentPaths: createExperimentPaths('CWD'),
      experimentName: 'EXP',
      mainModulePath: 'MMP',
      verbose: true,
      closeExperiment: jest.fn(),
      cleanupHandlers: [],
      logger,
      docker: <any> {},
    };
    hook = new HookCli(
      [ 'echo', '"HI"' ],
      'stats.csv',
    );
  });

  describe('prepare', () => {
    it('does nothing without a prepare command', async() => {
      await hook.prepare(context, false);

      expect(execSpy).not.toHaveBeenCalled();
    });

    it('runs the prepare command and logs its output', async() => {
      const script = 'console.log("out 1"); console.error("err 1"); console.log("out 2")';
      hook = new HookCli([ 'echo', '"HI"' ], undefined, undefined, [ process.execPath, '-e', script ]);
      await hook.prepare(context, false);

      expect(execSpy).toHaveBeenCalledWith(process.execPath, [ '-e', script ]);
      expect(logger.info).toHaveBeenCalledWith(
        `Running the prepare command of a CLI hook: ${process.execPath} -e ${script}`,
      );
      expect(logger.verbose).toHaveBeenCalledWith('out 1');
      expect(logger.verbose).toHaveBeenCalledWith('out 2');
      expect(logger.verbose).toHaveBeenCalledWith('err 1');
    });

    it('rejects if the prepare command exits with a non-zero code, with the last lines of stderr', async() => {
      const script = 'for (let i = 0; i < 25; i++) console.error("err " + i); process.exit(3)';
      hook = new HookCli([ 'echo', '"HI"' ], undefined, undefined, [ process.execPath, '-e', script ]);
      const lines = Array.from({ length: 20 }, (_, i) => `err ${i + 5}`).join('\n');

      await expect(hook.prepare(context, false)).rejects.toThrow(new Error(
        `The prepare command of a CLI hook (${process.execPath} -e ${script}) exited with code 3:\n${lines}`,
      ));
    });

    it('rejects if the prepare command exits with a non-zero code without stderr', async() => {
      const script = 'process.exit(1)';
      hook = new HookCli([ 'echo', '"HI"' ], undefined, undefined, [ process.execPath, '-e', script ]);

      await expect(hook.prepare(context, false)).rejects.toThrow(new Error(
        `The prepare command of a CLI hook (${process.execPath} -e ${script}) exited with code 1`,
      ));
    });

    it('rejects if the prepare command is stopped by a signal', async() => {
      const script = 'process.kill(process.pid, "SIGTERM")';
      hook = new HookCli([ 'echo', '"HI"' ], undefined, undefined, [ process.execPath, '-e', script ]);

      await expect(hook.prepare(context, false)).rejects.toThrow(new Error(
        `The prepare command of a CLI hook (${process.execPath} -e ${script}) exited with signal SIGTERM`,
      ));
    });

    it('rejects if the prepare command can not be started', async() => {
      hook = new HookCli([ 'echo', '"HI"' ], undefined, undefined, [ 'jbr-command-that-does-not-exist' ]);

      await expect(hook.prepare(context, false)).rejects.toThrow('ENOENT');
    });
  });

  describe('start', () => {
    it('should start the hook', async() => {
      const handler = await hook.start(context);

      expect(execSpy).toHaveBeenCalledWith('echo', [ '"HI"' ], { detached: process.platform !== 'win32' });
      expect((<CliProcessHandler> handler).processGroup).toBe(process.platform !== 'win32');
      expect(handler).toBeInstanceOf(CliProcessHandler);
      expect(fs.createWriteStream).toHaveBeenCalledWith(Path.join('CWD', 'output', 'logs', 'cli-stdout.txt'), 'utf8');
      expect(fs.createWriteStream).toHaveBeenCalledWith(Path.join('CWD', 'output', 'logs', 'cli-stderr.txt'), 'utf8');
    });

    it('should include the log name in the names of the log files', async() => {
      hook = new HookCli([ 'echo', '"HI"' ], undefined, 'source-1');
      await hook.start(context);

      const logs = Path.join('CWD', 'output', 'logs');
      expect(fs.createWriteStream).toHaveBeenCalledWith(Path.join(logs, 'cli-source-1-stdout.txt'), 'utf8');
      expect(fs.createWriteStream).toHaveBeenCalledWith(Path.join(logs, 'cli-source-1-stderr.txt'), 'utf8');
    });
  });

  describe('clean', () => {
    it('does nothing', async() => {
      await hook.clean(context, {});
    });
  });
});
