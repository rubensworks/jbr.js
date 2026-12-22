import { pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';
import * as fs from 'fs-extra';

const CHUNK_SIZE = 1024 * 1024;

/**
 * Read the triples of an N-Triples file, without parsing them.
 * Lines are decoded as latin1, which is faster than UTF-8, and lossless when they are also encoded as latin1.
 * @param path The path to an N-Triples file, which must be gzip-compressed if it ends with .gz.
 * @return Batches of lines that each contain one triple.
 */
export async function* readNTriplesLines(path: string): AsyncIterable<string[]> {
  const file = fs.createReadStream(path, { highWaterMark: CHUNK_SIZE });
  const chunks: AsyncIterable<Buffer> = path.endsWith('.gz') ?
    // Errors are also emitted by the returned stream
    pipeline(file, createGunzip({ chunkSize: CHUNK_SIZE }), () => {}) :
    file;
  let remainder = '';
  for await (const chunk of chunks) {
    const lines = (remainder + chunk.toString('latin1')).split('\n');
    remainder = lines.pop()!;
    yield lines.filter(isTriple);
  }
  yield [ remainder ].filter(isTriple);
}

function isTriple(line: string): boolean {
  return line.startsWith('<') || line.startsWith('_');
}
