import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type * as RDF from '@rdfjs/types';
import * as fs from 'fs-extra';
import { StreamParser, Writer } from 'n3';

/**
 * Write the distinct triples of an N-Quads stream to an N-Triples file, without their graphs.
 * The file only appears once all triples are written.
 * @param input An N-Quads stream.
 * @param file The N-Triples file.
 * @return The number of distinct triples.
 */
export async function writeDistinctTriples(input: Readable, file: string): Promise<number> {
  const writer = new Writer({ format: 'N-Triples' });
  const triples = new Set<string>();
  await pipeline(
    input,
    new StreamParser({ format: 'N-Quads' }),
    async function* toDistinctTriples(quads: AsyncIterable<RDF.Quad>) {
      for await (const quad of quads) {
        const triple = writer.quadToString(quad.subject, quad.predicate, quad.object);
        if (!triples.has(triple)) {
          triples.add(triple);
          yield triple;
        }
      }
    },
    fs.createWriteStream(`${file}.part`),
  );
  await fs.rename(`${file}.part`, file);
  return triples.size;
}
