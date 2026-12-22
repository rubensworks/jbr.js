# JBR Experiment - Sparqloscope

[![Build status](https://github.com/rubensworks/jbr.js/workflows/CI/badge.svg)](https://github.com/rubensworks/jbr.js/actions?query=workflow%3ACI)
[![Coverage Status](https://coveralls.io/repos/github/rubensworks/jbr.js/badge.svg?branch=master)](https://coveralls.io/github/rubensworks/jbr.js?branch=master)
[![npm version](https://badge.fury.io/js/%40jbr-experiment%2Fsparqloscope.svg)](https://www.npmjs.com/package/@jbr-experiment/sparqloscope)

A [jbr](https://github.com/rubensworks/jbr.js/tree/master/packages/jbr) experiment type for [Sparqloscope](https://github.com/ad-freiburg/sparqloscope),
a benchmark of about 100 queries that each evaluate a single SPARQL feature, such as joins, `OPTIONAL`, `MINUS`, `EXISTS`, `UNION`, aggregates, property paths, and functions.

Sparqloscope generates its queries for any given dataset, by selecting predicates and values based on the characteristics of that dataset.
By default, this experiment uses the [DBLP snapshot of April 2025](https://doi.org/10.4230/dblp.rdf.ntriples.2025-04-01) that is also used in the Sparqloscope paper.
Optionally, it can sample the dataset, which makes it small enough for CI or for engines that do not scale to hundreds of millions of triples.

## Requirements

* [Node.js](https://nodejs.org/en/) _(18 or higher)_
* [Docker](https://www.docker.com/) _(required for generating the queries using [QLever](https://github.com/ad-freiburg/qlever))_
* [jbr](https://github.com/rubensworks/jbr.js/tree/master/packages/jbr) _(required for initializing, preparing, and running experiments on the command line)_

## Quick start

### 1. Install jbr

[jbr](https://github.com/rubensworks/jbr.js/tree/master/packages/jbr) is a command line tool that enables experiments to be initialized, prepared, and started.
It can be installed from the npm registry:

```bash
$ npm install -g jbr
```
or
```bash
$ yarn global add jbr
```

### 2. Initialize a new experiment

Using the `jbr` CLI tool, initialize a new experiment:

```bash
$ jbr init sparqloscope my-experiment
$ cd my-experiment
```

This will create a new `my-experiment` directory with default configs for this experiment type.

### 3. Configure the required hooks

This experiment type requires you to configure a certain SPARQL endpoint to send queries to for the `hookSparqlEndpoint`.
A value for this hook can be set as follows, such as [`sparql-endpoint-comunica`](https://github.com/rubensworks/jbr.js/tree/master/packages/hook-sparql-endpoint-comunica):

```bash
$ jbr set-hook hookSparqlEndpoint sparql-endpoint-comunica
```

The endpoint must serve the prepared dataset in `generated/dataset.nt`.

### 4. Prepare the experiment

In order to run all preprocessing steps, such as creating all required datasets, invoke the prepare step:

```bash
$ jbr prepare
```

This performs the following steps, where each step is skipped if its output already exists (unless `jbr prepare -f` is used):

1. Download `dataset` if it is a URL, and write it to `generated/dataset.nt`, after sampling it if `sampleRate` is lower than 1.
2. Generate the queries for `generated/dataset.nt` into `generated/queries/`, by loading it into QLever, and running the Sparqloscope generator over it.

All prepared files will be contained in the `generated/` directory:
```text
generated/
  dataset.nt
  queries/
    date-day.sparql
    ...
    union-no-constraint.sparql
  source-dblp-2025-04-01.nt.gz   # If dataset is a URL, only needed for creating dataset.nt
  sparqloscope.benchmark.tsv     # The output of the Sparqloscope generator
```

Sparqloscope omits queries for features that do not occur in the dataset, such as the `date-*` queries if there are no dates.
The omitted queries are listed in `output/logs/sparqloscope-generation.txt`.

**The default dataset requires a download of 4.3 GiB. Without sampling, `dataset.nt` is 61 GB, and generating the queries requires additional disk space for a temporary QLever index.**

### 5. Run the experiment

Once the experiment has been fully configured and prepared, you can run it:

```bash
$ jbr run
```

Once the run step completes, results will be present in the `output/` directory.

Some queries can be very expensive for certain engines.
These can be skipped by only running queries that match a regular expression, such as `jbr run -f '^(?!exists-join-)'`.

## Sampling

With a `sampleRate` lower than 1, only a part of the dataset is used:

1. Each IRI subject is sampled with a probability of `sampleRate`, based on a hash of `sampleSeed` and the subject.
2. All subjects that sampled subjects refer to are added, and all subjects that those refer to, for a total of `sampleHops` hops.
   Without this, most joins would become empty.
3. All triples of all these subjects are kept.

The size of the sample is therefore larger than `sampleRate`, and depends on how strongly the dataset is connected.
The queries are generated for the sample, so they can use other predicates than those that would be generated for the full dataset.

For the default dataset, `sampleHops`, and `sampleSeed`, this results in the following samples:

| `sampleRate` | Triples | Size |
|---|---:|---:|
| `1` | 515 480 441 | 61 GB |
| `0.0007` | 876 344 | 110 MB |
| `0.0004` | 525 701 | 66 MB |
| `0.00025` | 334 013 | 42 MB |

Generating a sample of this dataset takes about 15 minutes, after its download.
The generator selects its queries by relative predicate sizes, but uses fixed `LIMIT`s for the `result-size-*` queries, so several of these can produce the same results over small samples.

The same parameters always produce the same sample.
The dataset is streamed, so memory usage only depends on the number of subjects in the sample.

## Output

The following output is generated after an experiment has run.

`output/query-times.csv` (one line per query, aggregated over the replication rounds):
```csv
name;id;error;errorDescription;failures;hash;httpRequests;httpRequestsMax;httpRequestsMin;httpRequestsStd;replication;results;resultsMax;resultsMin;time;timeMax;timeMin;times;timestamps;timestampsMax;timestampsMin;timestampsStd;timeStd;timestampsAll
date-day;0;false;;0;99914b932bd37a50b983c5e7c90ae93b;0;0;0;0;2;1;1;1;21;21;21;21 21;21;21;21;0;0;"[[21],[21]]"
date-month;0;false;;0;99914b932bd37a50b983c5e7c90ae93b;0;0;0;0;2;1;1;1;33;43;23;43 23;32.5;43;22;10.5;10;"[[43],[22]]"
```

Next to this, `output/query-results-raw.json` contains the raw query results,
and `output/logs/` contains the log of the query generation and `load-time.csv`, the time in milliseconds to start the endpoint.

## Configuration

The default generated configuration file (`jbr-experiment.json`) for this experiment looks as follows:

```json
{
  "@context": [
    "https://linkedsoftwaredependencies.org/bundles/npm/jbr/^6.0.0/components/context.jsonld",
    "https://linkedsoftwaredependencies.org/bundles/npm/@jbr-experiment/sparqloscope/^6.0.0/components/context.jsonld"
  ],
  "@id": "urn:jbr:my-experiment",
  "@type": "ExperimentSparqloscope",
  "dataset": "https://drops.dagstuhl.de/storage/artifacts/dblp/rdf/2025/dblp-2025-04-01.nt.gz",
  "sampleRate": 1,
  "sampleHops": 2,
  "sampleSeed": "sparqloscope-sample-v1",
  "generatorMemory": "10G",
  "endpointUrl": "http://localhost:3001/sparql",
  "endpointUrlExternal": "http://localhost:3001/sparql",
  "queryRunnerReplication": 3,
  "queryRunnerWarmupRounds": 1,
  "queryRunnerRequestDelay": 0,
  "queryRunnerEndpointAvailabilityCheckTimeout": 1000,
  "queryRunnerUrlParams": {},
  "queryRunnerRecordTimestamps": "first",
  "hookSparqlEndpoint": {
    "@id": "urn:jbr:my-experiment:hookSparqlEndpoint",
    "@type": "HookNonConfigured"
  }
}
```

Any config changes require re-running the prepare step.

### Configuration fields

* `dataset`: The URL of an N-Triples file, or a path relative to the experiment directory. The file must be gzip-compressed if its name ends with `.gz`, and terms must be separated by a single space.
* `sampleRate`: The fraction of IRI subjects to sample. The full dataset is used for `1`.
* `sampleHops`: The number of hops from sampled subjects over which other subjects are included in the sample.
* `sampleSeed`: Seed for sampling subjects.
* `generatorMemory`: The memory limit of the QLever server that is used to generate the queries. The default is sufficient for samples, larger datasets can require more.
* `endpointUrl`: URL through which the SPARQL endpoint of the `hookSparqlEndpoint` hook will be exposed.
* `endpointUrlExternal`: URL through which the SPARQL endpoint of the `hookSparqlEndpoint` hook will be exposed. This will be used for waiting until the endpoint is available.
* `queryRunnerReplication`: Number of replication runs for [`sparql-benchmark-runner`](https://github.com/comunica/sparql-benchmark-runner.js).
* `queryRunnerWarmupRounds`: Number of warmup runs for [`sparql-benchmark-runner`](https://github.com/comunica/sparql-benchmark-runner.js).
* `queryRunnerRequestDelay`: Delay between requests in milliseconds for [`sparql-benchmark-runner`](https://github.com/comunica/sparql-benchmark-runner.js).
* `queryRunnerEndpointAvailabilityCheckTimeout`: Timeout in milliseconds for checking if the SPARQL endpoint is available.
* `queryRunnerUrlParams`: A JSON record of string mappings containing URL parameters that will be passed to the SPARQL endpoint.
* `queryTimeoutFallback`: An optional timeout value for a single query in milliseconds, to be used as fallback in case the SPARQL endpoint hook's timeout fails. This should always be higher than the timeout value configured in the SPARQL endpoint hook.
* `queryRunnerRecordTimestamps`: If result arrival times must be recorded. Can be `none`, `first` (default for new experiments), or `all`. As the `result-size-*` queries can produce millions of results, `all` can produce very large output files.

## License

jbr.js is written by [Ruben Taelman](http://www.rubensworks.net/).

This code is copyrighted by [Ghent University – imec](http://idlab.ugent.be/)
and released under the [MIT license](http://opensource.org/licenses/MIT).

Sparqloscope is developed by the [Chair of Algorithms and Data Structures of the University of Freiburg](https://ad.informatik.uni-freiburg.de/), and is released under the [Apache 2.0 license](https://github.com/ad-freiburg/sparqloscope/blob/main/LICENSE).
