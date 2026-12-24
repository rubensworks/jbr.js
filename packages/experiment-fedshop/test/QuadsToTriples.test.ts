import * as os from 'node:os';
import * as Path from 'node:path';
import { Readable } from 'node:stream';
import * as fs from 'fs-extra';
import { writeDistinctTriples } from '../lib/QuadsToTriples';

describe('writeDistinctTriples', () => {
  let directory: string;

  beforeEach(async() => {
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'jbr-fedshop-triples-'));
  });

  afterEach(async() => {
    await fs.remove(directory);
  });

  it('writes the distinct triples without their graphs', async() => {
    const file = Path.join(directory, 'a.nt');
    const input = Readable.from([
      '<ex:s>\t<ex:p>\t"a b"@en\t<http://www.vendor0.fr/> .\n',
      '<ex:s>\t<ex:p>\t"a b"@en\t<http://www.vendor0.fr/> .\n<ex:s> <ex:p> ',
      '<ex:o> <http://www.vendor0.fr/> .\n<ex:s> <ex:p> "1"^^<http://www.w3.org/2001/XMLSchema#integer> .\n',
    ]);
    await expect(writeDistinctTriples(input, file)).resolves.toBe(3);
    await expect(fs.readFile(file, 'utf8')).resolves.toBe(`<ex:s> <ex:p> "a b"@en .
<ex:s> <ex:p> <ex:o> .
<ex:s> <ex:p> "1"^^<http://www.w3.org/2001/XMLSchema#integer> .
`);
    await expect(fs.pathExists(`${file}.part`)).resolves.toBe(false);
  });

  it('does not create the file if the input is invalid', async() => {
    const file = Path.join(directory, 'a.nt');
    await expect(writeDistinctTriples(Readable.from([ '<ex:s> <ex:p> .\n' ]), file)).rejects
      .toThrow('Expected entity but got . on line 1.');
    await expect(fs.pathExists(file)).resolves.toBe(false);
  });
});
