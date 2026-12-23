import * as os from 'node:os';
import * as Path from 'node:path';
import { gzipSync } from 'node:zlib';
import * as fs from 'fs-extra';
import { readNTriplesLines } from '../lib/NTriplesReader';

async function readAll(path: string): Promise<string[]> {
  const lines: string[] = [];
  for await (const batch of readNTriplesLines(path)) {
    lines.push(...batch);
  }
  return lines;
}

describe('readNTriplesLines', () => {
  let dir: string;

  beforeEach(async() => {
    dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'jbr-sparqloscope-'));
  });

  afterEach(async() => {
    await fs.remove(dir);
  });

  it('should read triples, and skip comments and empty lines', async() => {
    const path = Path.join(dir, 'data.nt');
    await fs.writeFile(path, '# Comment\n<a> <b> <c> .\n\n_:a <b> "c" .\n');
    await expect(readAll(path)).resolves.toEqual([ '<a> <b> <c> .', '_:a <b> "c" .' ]);
  });

  it('should read a last triple without newline', async() => {
    const path = Path.join(dir, 'data.nt');
    await fs.writeFile(path, '<a> <b> <c> .\n<d> <e> <f> .');
    await expect(readAll(path)).resolves.toEqual([ '<a> <b> <c> .', '<d> <e> <f> .' ]);
  });

  it('should read triples that span multiple chunks', async() => {
    const path = Path.join(dir, 'data.nt');
    const line = `<a> <b> "${'c'.repeat(700_000)}" .`;
    await fs.writeFile(path, `${line}\n${line}\n${line}\n`);
    await expect(readAll(path)).resolves.toEqual([ line, line, line ]);
  });

  it('should read gzip-compressed files', async() => {
    const path = Path.join(dir, 'data.nt.gz');
    await fs.writeFile(path, gzipSync('<a> <b> <c> .\n'));
    await expect(readAll(path)).resolves.toEqual([ '<a> <b> <c> .' ]);
  });

  it('should reject on missing files', async() => {
    await expect(readAll(Path.join(dir, 'missing.nt'))).rejects.toThrow('ENOENT');
    await expect(readAll(Path.join(dir, 'missing.nt.gz'))).rejects.toThrow('ENOENT');
  });

  it('should reject on truncated gzip-compressed files', async() => {
    const path = Path.join(dir, 'data.nt.gz');
    await fs.writeFile(path, gzipSync('<a> <b> <c> .\n'.repeat(1_000)).subarray(0, 40));
    await expect(readAll(path)).rejects.toThrow('unexpected end of file');
  });
});
