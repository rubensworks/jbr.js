import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as os from 'node:os';
import * as Path from 'node:path';
import { PassThrough } from 'node:stream';
import v8 from 'node:v8';
import { gzipSync } from 'node:zlib';
import * as fs from 'fs-extra';
import { HdtDocument } from 'hdt-js';
import type { ITaskContext } from '../../lib/task/ITaskContext';
import { HdtConverter } from '../../lib/util/HdtConverter';
import { TestLogger } from '../TestLogger';

const N_TRIPLES = `<http://ex.org/s1> <http://ex.org/p> <http://ex.org/o1> .
<http://ex.org/s1> <http://ex.org/p> "a" .
<http://ex.org/s2> <http://ex.org/q> "b"^^<http://www.w3.org/2001/XMLSchema#string> .
`;

/**
 * A child process that never runs, and that only exits when it is killed or when the test makes it.
 */
class FakeChildProcess extends EventEmitter {
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public readonly kill = jest.fn(() => {
    this.emit('close', null, 'SIGTERM');
    return true;
  });
}

describe('HdtConverter', () => {
  let root: string;
  let generated: string;
  let logs: string;
  let context: ITaskContext;

  beforeEach(async() => {
    root = await fs.mkdtemp(Path.join(os.tmpdir(), 'jbr-hdt-converter-'));
    generated = Path.join(root, 'generated');
    logs = Path.join(root, 'output', 'logs');
    await fs.ensureDir(generated);
    await fs.writeFile(Path.join(generated, 'dataset.nt'), N_TRIPLES);
    context = <any> {
      experimentPaths: { root, generated, output: Path.join(root, 'output') },
      logger: new TestLogger(),
      cleanupHandlers: [],
    };
  });

  afterEach(async() => {
    jest.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  async function countTriples(path: string): Promise<number> {
    const document = await HdtDocument.fromFile(path);
    try {
      return await document.countQuads();
    } finally {
      await document.close();
    }
  }

  async function temporaryDirectories(): Promise<string[]> {
    return (await fs.readdir(generated)).filter(file => file.startsWith('.hdt-'));
  }

  describe('validateOptions', () => {
    it.each([
      {},
      { threads: 1 },
      { threads: 8 },
      { memoryBudget: '512M' },
      { memoryBudget: '1.5G' },
      { memoryBudget: '2GiB' },
      { memoryBudget: '1024' },
      { threads: 4, memoryBudget: '4g' },
    ])('should accept %o', (options) => {
      expect(() => HdtConverter.validateOptions(options)).not.toThrow();
    });

    it.each([ 0, -1, 1.5, Number.NaN ])('should throw on %s threads', (threads) => {
      expect(() => HdtConverter.validateOptions({ threads }))
        .toThrow(`Invalid HDT threads ${threads}, must be a positive integer`);
    });

    it.each([ '', 'lots', '0', '0G', '4X', '-1G' ])('should throw on memory budget %p', (memoryBudget) => {
      expect(() => HdtConverter.validateOptions({ memoryBudget }))
        .toThrow(`Invalid HDT memory budget '${memoryBudget}', must be a positive number of bytes, such as 512M or 4G`);
    });

    it('should be invoked by the constructor', () => {
      expect(() => new HdtConverter(context, false, 'test', { threads: 0 }))
        .toThrow(`Invalid HDT threads 0, must be a positive integer`);
    });
  });

  describe('parseSize', () => {
    it.each([
      [ '1024', 1_024 ],
      [ '1k', 1_024 ],
      [ '512M', 536_870_912 ],
      [ '512MB', 536_870_912 ],
      [ '1.5G', 1_610_612_736 ],
      [ '2GiB', 2_147_483_648 ],
      [ '1T', 1_099_511_627_776 ],
    ])('should parse %s', (size, bytes) => {
      expect(HdtConverter.parseSize(size)).toBe(bytes);
    });
  });

  describe('generate', () => {
    it('should generate an HDT file, its index, and its counts file', async() => {
      await new HdtConverter(context, false, 'test').generate();

      await expect(countTriples(Path.join(generated, 'dataset.hdt'))).resolves.toBe(3);
      await expect(fs.pathExists(Path.join(generated, 'dataset.hdt.index.v1-1'))).resolves.toBe(true);
      await expect(fs.pathExists(Path.join(generated, 'dataset.hdt.counts'))).resolves.toBe(true);
      await expect(fs.readFile(Path.join(logs, 'test-hdt.txt'), 'utf8')).resolves.toMatch(/Took \d+\.\d s\n$/u);
      await expect(fs.readFile(Path.join(logs, 'test-hdt-index.txt'), 'utf8')).resolves.toMatch(/Took \d+\.\d s\n$/u);
      await expect(temporaryDirectories()).resolves.toEqual([]);
      expect(context.cleanupHandlers).toEqual([]);
      expect(context.logger.info).toHaveBeenCalledWith(`Converting test dataset to HDT`);
      expect(context.logger.info)
        .toHaveBeenCalledWith(expect.stringMatching(/^ {2}Created the HDT file in \d+\.\d s$/u));
      expect(context.logger.info)
        .toHaveBeenCalledWith(expect.stringMatching(/^ {2}Created its index and counts file in \d+\.\d s$/u));
    });

    it('should generate an HDT file from a dataset compressed with gzip', async() => {
      await fs.remove(Path.join(generated, 'dataset.nt'));
      await fs.writeFile(Path.join(generated, 'dataset.nt.gz'), gzipSync(N_TRIPLES));

      await new HdtConverter(context, false, 'test', { dataset: 'dataset.nt.gz' }).generate();

      await expect(countTriples(Path.join(generated, 'dataset.hdt'))).resolves.toBe(3);
      await expect(fs.pathExists(Path.join(generated, 'dataset.hdt.counts'))).resolves.toBe(true);
    });

    function mockHeapSizeLimit(bytes: number): void {
      const statistics = v8.getHeapStatistics();
      jest.spyOn(v8, 'getHeapStatistics').mockReturnValue({ ...statistics, heap_size_limit: bytes });
    }

    it('should pass the options to hdt-js, and raise the heap for the memory budget', async() => {
      mockHeapSizeLimit(64 * 2 ** 20);
      const spawn = jest.spyOn(childProcess, 'spawn');

      await new HdtConverter(context, false, 'test', { threads: 2, memoryBudget: '64M' }).generate();

      await expect(countTriples(Path.join(generated, 'dataset.hdt'))).resolves.toBe(3);
      expect(spawn).toHaveBeenCalledTimes(2);
      const [ createCommand, createArgs, createOptions ] = spawn.mock.calls[0];
      expect(createCommand).toBe(process.execPath);
      expect(createArgs).toEqual([
        '--max-old-space-size=128',
        require.resolve('hdt-js/bin/hdt-js.js'),
        'create',
        Path.join(generated, 'dataset.nt'),
        '-o',
        expect.stringMatching(/[/\\]\.hdt-[^/\\]+[/\\]dataset\.hdt$/u),
        '--threads',
        '2',
        '--memory-budget',
        '64M',
      ]);
      const temporaryDirectory = Path.dirname(createArgs[5]);
      expect(Path.dirname(temporaryDirectory)).toBe(generated);
      expect(createOptions).toMatchObject({ env: { TMPDIR: temporaryDirectory }});
      expect(spawn.mock.calls[1][1]).toEqual([
        '--max-old-space-size=128',
        require.resolve('hdt-js/bin/hdt-js.js'),
        'index',
        Path.join(temporaryDirectory, 'dataset.hdt'),
        '--memory-budget',
        '64M',
      ]);
      await expect(fs.pathExists(temporaryDirectory)).resolves.toBe(false);
    });

    it('should not lower the heap for the memory budget', async() => {
      mockHeapSizeLimit(128 * 2 ** 20);
      const spawn = jest.spyOn(childProcess, 'spawn');

      await new HdtConverter(context, false, 'test', { memoryBudget: '64M' }).generate();

      expect(spawn.mock.calls[0][1]).toEqual([
        require.resolve('hdt-js/bin/hdt-js.js'),
        'create',
        Path.join(generated, 'dataset.nt'),
        '-o',
        expect.anything(),
        '--memory-budget',
        '64M',
      ]);
      expect(spawn.mock.calls[1][1]).toEqual([
        require.resolve('hdt-js/bin/hdt-js.js'),
        'index',
        expect.anything(),
        '--memory-budget',
        '64M',
      ]);
    });

    it('should not pass options to hdt-js by default', async() => {
      const spawn = jest.spyOn(childProcess, 'spawn');

      await new HdtConverter(context, false, 'test').generate();

      expect(spawn.mock.calls[0][1]).toEqual([
        require.resolve('hdt-js/bin/hdt-js.js'),
        'create',
        Path.join(generated, 'dataset.nt'),
        '-o',
        expect.anything(),
      ]);
      expect(spawn.mock.calls[1][1]).toEqual([
        require.resolve('hdt-js/bin/hdt-js.js'),
        'index',
        expect.anything(),
      ]);
    });

    it('should skip if the HDT file exists', async() => {
      await fs.writeFile(Path.join(generated, 'dataset.hdt'), 'OLD');
      const runHdtJs = jest.spyOn(HdtConverter.prototype, 'runHdtJs');

      await new HdtConverter(context, false, 'test').generate();

      expect(runHdtJs).not.toHaveBeenCalled();
      expect(context.logger.info).toHaveBeenCalledWith(`  Skipped`);
      await expect(fs.readFile(Path.join(generated, 'dataset.hdt'), 'utf8')).resolves.toBe('OLD');
    });

    it('should overwrite existing files if forced', async() => {
      for (const file of [ 'dataset.hdt', 'dataset.hdt.index.v1-1', 'dataset.hdt.counts' ]) {
        await fs.writeFile(Path.join(generated, file), 'OLD');
      }

      await new HdtConverter(context, true, 'test').generate();

      await expect(countTriples(Path.join(generated, 'dataset.hdt'))).resolves.toBe(3);
      await expect(fs.readFile(Path.join(generated, 'dataset.hdt.index.v1-1'), 'utf8')).resolves.not.toBe('OLD');
      await expect(fs.readFile(Path.join(generated, 'dataset.hdt.counts'), 'utf8')).resolves.not.toBe('OLD');
    });

    it('should reject and keep existing files if hdt-js fails', async() => {
      await fs.writeFile(Path.join(generated, 'dataset.nt'), '<http://ex.org/s> <http://ex.org/p> "unterminated .\n');
      await fs.writeFile(Path.join(generated, 'dataset.hdt'), 'OLD');

      await expect(new HdtConverter(context, true, 'test').generate()).rejects
        .toThrow(`HDT conversion with 'hdt-js create' failed with exit code 1, see ${Path.join(logs, 'test-hdt.txt')}`);

      await expect(fs.readFile(Path.join(logs, 'test-hdt.txt'), 'utf8')).resolves
        .toContain('Expected \'"\' at the end of the literal');
      await expect(fs.readFile(Path.join(generated, 'dataset.hdt'), 'utf8')).resolves.toBe('OLD');
      await expect(temporaryDirectories()).resolves.toEqual([]);
      expect(context.cleanupHandlers).toEqual([]);
    });

    it('should reject if hdt-js can not be started', async() => {
      jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
        const child = new FakeChildProcess();
        setImmediate(() => child.emit('error', new Error('spawn failed')));
        return <any> child;
      });

      await expect(new HdtConverter(context, false, 'test').generate()).rejects.toThrow('spawn failed');

      await expect(temporaryDirectories()).resolves.toEqual([]);
      expect(context.cleanupHandlers).toEqual([]);
    });

    it('should stop hdt-js and remove temporary files when the experiment is interrupted', async() => {
      const child = new FakeChildProcess();
      jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
        setImmediate(() => {
          context.cleanupHandlers[0]().catch(() => {
            // A failing cleanup leaves the temporary directory behind, which is checked below
          });
        });
        return <any> child;
      });

      await expect(new HdtConverter(context, false, 'test').generate()).rejects
        .toThrow(`HDT conversion with 'hdt-js create' failed with signal SIGTERM, see ${Path.join(logs, 'test-hdt.txt')}`);

      expect(child.kill).toHaveBeenCalledWith();
      await expect(temporaryDirectories()).resolves.toEqual([]);
      await expect(fs.pathExists(Path.join(generated, 'dataset.hdt'))).resolves.toBe(false);
      expect(context.cleanupHandlers).toEqual([]);
    });

    it('should remove temporary files if a failure happens before hdt-js is started', async() => {
      jest.spyOn(HdtConverter.prototype, 'runHdtJs').mockRejectedValue(new Error('failure'));

      await expect(new HdtConverter(context, false, 'test').generate()).rejects.toThrow('failure');

      await expect(temporaryDirectories()).resolves.toEqual([]);
      expect(context.cleanupHandlers).toEqual([]);
    });
  });
});
