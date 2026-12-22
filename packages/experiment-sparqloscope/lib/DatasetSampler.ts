import * as fs from 'fs-extra';
import { readNTriplesLines } from './NTriplesReader';

/**
 * Samples an N-Triples file by subject, in a streaming manner.
 *
 * IRI subjects are sampled at the given rate.
 * As only sampling subjects would break most joins, subjects that are referred to by sampled subjects are included too,
 * up to the given number of hops. All triples of all included subjects are kept.
 */
export class DatasetSampler {
  private readonly referred: Set<string>[] = [];

  public constructor(
    public readonly options: {
      input: string;
      output: string;
      rate: number;
      hops: number;
      seed: string;
      log: (message: string) => void;
    },
  ) {}

  /**
   * Write the sample.
   * @return The number of triples in the sample.
   */
  public async sample(): Promise<number> {
    for (let hop = 0; hop < this.options.hops; hop++) {
      this.referred.push(await this.collectReferred(hop));
      this.options.log(`  Included ${this.referred[hop].size} subjects at hop ${hop + 1}`);
    }
    return await this.write();
  }

  /**
   * Collect the objects of all subjects that are included at the given hop, and that are not included yet themselves.
   * @param hop A number of hops, where 0 refers to the sampled subjects.
   */
  private async collectReferred(hop: number): Promise<Set<string>> {
    const objects = new Set<string>();
    let lastSubject = '';
    let include = false;
    for await (const lines of readNTriplesLines(this.options.input)) {
      for (const line of lines) {
        const subjectEnd = line.indexOf(' ');
        if (!isSubject(line, lastSubject, subjectEnd)) {
          lastSubject = line.slice(0, subjectEnd);
          include = this.getHop(lastSubject) === hop;
        }
        if (include) {
          const objectStart = line.indexOf(' ', subjectEnd + 1) + 1;
          if (line[objectStart] !== '"') {
            const object = line.slice(objectStart, line.indexOf(' ', objectStart));
            if (this.getHop(object) === undefined) {
              // Copy the string, as slices keep the full chunk they originate from in memory
              objects.add(Buffer.from(object, 'latin1').toString('latin1'));
            }
          }
        }
      }
    }
    return objects;
  }

  /**
   * Write all triples of the included subjects.
   */
  private async write(): Promise<number> {
    const output = await fs.open(this.options.output, 'w');
    let count = 0;
    let lastSubject = '';
    let include = false;
    try {
      for await (const lines of readNTriplesLines(this.options.input)) {
        const included: string[] = [];
        for (const line of lines) {
          const subjectEnd = line.indexOf(' ');
          if (!isSubject(line, lastSubject, subjectEnd)) {
            lastSubject = line.slice(0, subjectEnd);
            include = this.getHop(lastSubject) !== undefined;
          }
          if (include) {
            included.push(line, '\n');
            count++;
          }
        }
        await fs.write(output, Buffer.from(included.join(''), 'latin1'));
      }
    } finally {
      await fs.close(output);
    }
    return count;
  }

  /**
   * Determine after how many hops the given subject is included, or undefined if it is not included.
   * @param subject A subject in N-Triples syntax.
   */
  private getHop(subject: string): number | undefined {
    if (subject.startsWith('<') && hash(this.options.seed + subject) < this.options.rate) {
      return 0;
    }
    const index = this.referred.findIndex(subjects => subjects.has(subject));
    return index === -1 ? undefined : index + 1;
  }
}

function isSubject(line: string, subject: string, subjectEnd: number): boolean {
  return subject.length === subjectEnd && line.startsWith(subject);
}

/**
 * Hash a string uniformly to [0, 1), using FNV-1a with the finalizer of MurmurHash3.
 * @param value A latin1 string.
 */
export function hash(value: string): number {
  let result = 0x811C9DC5;
  for (let i = 0; i < value.length; i++) {
    // eslint-disable-next-line unicorn/prefer-code-point -- all characters are latin1, for which this is faster
    result = Math.imul(result ^ value.charCodeAt(i), 0x01000193);
  }
  result = Math.imul(result ^ (result >>> 16), 0x85EBCA6B);
  result = Math.imul(result ^ (result >>> 13), 0xC2B2AE35);
  return ((result ^ (result >>> 16)) >>> 0) / 0x100000000;
}
