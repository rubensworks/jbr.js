import * as os from 'node:os';
import * as Path from 'node:path';
import * as fs from 'fs-extra';
import { DatasetSampler, hash } from '../lib/DatasetSampler';

describe('DatasetSampler', () => {
  let dir: string;
  let log: jest.Mock;

  beforeEach(async() => {
    dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'jbr-sparqloscope-'));
    log = jest.fn();
  });

  afterEach(async() => {
    await fs.remove(dir);
  });

  async function sample(data: string, options: { rate: number; hops: number; seed?: string }): Promise<string> {
    const input = Path.join(dir, 'input.nt');
    const output = Path.join(dir, 'output.nt');
    await fs.writeFile(input, data);
    const count = await new DatasetSampler({ input, output, seed: 'seed', log, ...options }).sample();
    const result = await fs.readFile(output, 'utf8');
    expect(result.split('\n')).toHaveLength(count + 1);
    return result;
  }

  // Determine a subject that is sampled at a rate of 0.5, and other ones that are not
  const subjects = Array.from({ length: 20 }, (_, i) => `<ex:${i}>`);
  const sampled = subjects.find(subject => hash(`seed${subject}`) < 0.5);
  const [ other1, other2, other3 ] = subjects.filter(subject => hash(`seed${subject}`) >= 0.5);

  it('should keep all triples for a rate of 1', async() => {
    const data = `<ex:a> <ex:p> "é😀" .\n<ex:a> <ex:p> <ex:b> .\n<ex:b> <ex:p> "b"@en .\n`;
    await expect(sample(data, { rate: 1, hops: 0 })).resolves.toBe(data);
    expect(log).not.toHaveBeenCalled();
  });

  it('should keep no triples for a rate of 0', async() => {
    await expect(sample(`<ex:a> <ex:p> <ex:b> .\n`, { rate: 0, hops: 2 })).resolves.toBe('');
  });

  it('should only keep triples of sampled subjects without hops', async() => {
    await expect(sample(
      `${sampled} <ex:p> ${other1} .\n${other1} <ex:p> "1" .\n${sampled} <ex:p> "0" .\n`,
      { rate: 0.5, hops: 0 },
    )).resolves.toBe(`${sampled} <ex:p> ${other1} .\n${sampled} <ex:p> "0" .\n`);
  });

  it('should include referred subjects up to the given number of hops', async() => {
    const data = [
      // Subjects can occur before the triples that refer to them
      `${other2} <ex:p> ${other3} .`,
      `${other2} <ex:p> ${sampled} .`,
      `_:b0 <ex:p> ${other2} .`,
      `${sampled} <ex:p> _:b0 .`,
      `${sampled} <ex:p> ${other1} .`,
      `${sampled} <ex:p> "${other3} literal" .`,
      // Referring back to an included subject has no effect
      `${other1} <ex:p> ${sampled} .`,
      `${other3} <ex:p> "3" .`,
      `_:b1 <ex:p> "not referred to" .`,
    ];
    await expect(sample(`${data.join('\n')}\n`, { rate: 0.5, hops: 1 }))
      .resolves.toBe(`${data.slice(2, 7).join('\n')}\n`);
    await expect(sample(`${data.join('\n')}\n`, { rate: 0.5, hops: 2 }))
      .resolves.toBe(`${data.slice(0, 7).join('\n')}\n`);
    expect(log).toHaveBeenLastCalledWith('  Included 1 subjects at hop 2');
  });

  it('should produce different samples for different seeds', async() => {
    const data = subjects.map(subject => `${subject} <ex:p> "o" .\n`).join('');
    const sampleA = await sample(data, { rate: 0.5, hops: 0, seed: 'a' });
    await expect(sample(data, { rate: 0.5, hops: 0, seed: 'a' })).resolves.toBe(sampleA);
    await expect(sample(data, { rate: 0.5, hops: 0, seed: 'b' })).resolves.not.toBe(sampleA);
  });

  it('should sample approximately at the given rate', async() => {
    const data = Array.from({ length: 10_000 }, (_, i) => `<ex:${i}> <ex:p> "o" .\n`).join('');
    const lines = (await sample(data, { rate: 0.1, hops: 0 })).split('\n').length;
    expect(lines).toBeGreaterThan(900);
    expect(lines).toBeLessThan(1_100);
  });
});
