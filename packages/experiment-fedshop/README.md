# JBR Experiment - FedShop

[![Build status](https://github.com/rubensworks/jbr.js/workflows/CI/badge.svg)](https://github.com/rubensworks/jbr.js/actions?query=workflow%3ACI)
[![Coverage Status](https://coveralls.io/repos/github/rubensworks/jbr.js/badge.svg?branch=master)](https://coveralls.io/github/rubensworks/jbr.js?branch=master)
[![npm version](https://badge.fury.io/js/%40jbr-experiment%2Ffedshop.svg)](https://www.npmjs.com/package/@jbr-experiment/fedshop)

A [jbr](https://github.com/rubensworks/jbr.js/tree/master/packages/jbr) experiment type for the federated query benchmark [FedShop](https://github.com/GDD-Nantes/FedShop).

FedShop simulates an e-commerce federation, in which each member is a vendor or a rating site with its own SPARQL endpoint.
The federation grows in 10 batches: batch `b` has `10 * (b + 1)` vendors and as many rating sites, so from 20 up to 200 members.
The queries are sent to the SPARQL endpoint of a federation engine over these members.

The datasets, queries, and expected results are taken from [FedShop200](https://zenodo.org/records/12204740) on Zenodo,
which contains 12 query templates with 10 instances each, and is published under the [CC BY 4.0 license](https://creativecommons.org/licenses/by/4.0/).
This experiment downloads them, and does not redistribute them.
When publishing results, please cite FedShop:

```bibtex
@inproceedings{dang2023fedshop,
  title={FedShop: A Benchmark for Testing the Scalability of SPARQL Federation Engines},
  author={Dang, Minh-Hoang and Aimonier-Davat, Julien and Molli, Pascal and Hartig, Olaf and Skaf-Molli, Hala and Le Crom, Yotlan},
  booktitle={International Semantic Web Conference},
  pages={285--301},
  year={2023},
  organization={Springer}
}
```

## Requirements

* [Node.js](https://nodejs.org/en/) _(18 or higher)_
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
$ jbr init fedshop my-experiment
$ cd my-experiment
```

This will create a new `my-experiment` directory with default configs for this experiment type.

### 3. Configure the required hooks

This experiment type requires two hooks:

* `hookSparqlEndpoint`: The SPARQL endpoint of the federation engine that is benchmarked, which must be exposed at `endpointUrl`.
* `hookSparqlEndpointSources`: A list of hooks that start the SPARQL endpoints of the federation members.
  They are started in the given order, with at most `sourceStartConcurrency` starting at the same time.
  If `sourceUrlsExternal` contains a URL at the index of a hook, that hook counts as started once the URL is available.

This experiment does not dictate how the members are served,
but they are available as N-Triples files in `generated/datasets/` after the prepare step (see below),
in the order of `ExperimentFedShop.getMembers`: first the vendors, then the rating sites.
For example, with the [`cli`](https://github.com/rubensworks/jbr.js/tree/master/packages/hook-cli) hook,
each member can be served by [Comunica](https://github.com/comunica/comunica),
with Comunica as federation engine over them, by setting the following in `jbr-experiment.json`:

```text
...
  "sourceUrlsExternal": [
    "http://localhost:4001/sparql",
    "http://localhost:4002/sparql",
    ...
  ],
  "hookSparqlEndpoint": {
    "@id": "urn:jbr:my-experiment:hookSparqlEndpoint",
    "@type": "HookCli",
    "entrypoint": [
      "npx", "comunica-sparql-http",
      "sparql@http://localhost:4001/sparql",
      "sparql@http://localhost:4002/sparql",
      ...
      "-p", "3001"
    ],
    "statsFilePath": "output/stats-engine.csv",
    "logName": "engine"
  },
  "hookSparqlEndpointSources": [
    {
      "@id": "urn:jbr:my-experiment:hookSparqlEndpointSources_vendor0",
      "@type": "HookCli",
      "entrypoint": [ "npx", "comunica-sparql-file-http", "generated/datasets/vendor0.nt", "-p", "4001" ],
      "statsFilePath": "output/stats-vendor0.csv",
      "logName": "vendor0"
    },
    {
      "@id": "urn:jbr:my-experiment:hookSparqlEndpointSources_vendor1",
      "@type": "HookCli",
      "entrypoint": [ "npx", "comunica-sparql-file-http", "generated/datasets/vendor1.nt", "-p", "4002" ],
      "statsFilePath": "output/stats-vendor1.csv",
      "logName": "vendor1"
    },
    ...
  ]
...
```

Alternatively, the hooks can be set via `jbr set-hook`.
As `jbr init` creates a single entry for `hookSparqlEndpointSources`,
first turn it into a list with one entry per member in `jbr-experiment.json`,
after which each source can be set by its index:

```bash
$ jbr set-hook hookSparqlEndpoint sparql-endpoint-comunica
$ jbr set-hook hookSparqlEndpointSources/0 cli
```

### 4. Prepare the experiment

In order to download the members of the batch, the queries, and their expected results, invoke the prepare step:

```bash
$ jbr prepare
```

All prepared files will be contained in the `generated/` directory:
```text
generated/
  datasets/         The distinct triples of each member, without its named graph: <member>.nt
  queries/          The instances of each query template, separated by blank lines: <query>.sparql
  results/          The expected results of each instance over the batch: <query>/<instance>.csv
  manifest.json     The parameters that the files were generated for
```

Only the members of the batch are downloaded from the 2 GB dataset archive, which is 87 MB for batch 0 (20 members, 3.6 million distinct triples),
198 MB for batch 1, and 1 GB for batch 9.

The prepare step is skipped if `manifest.json` matches the parameters, and the datasets and queries exist in `generated/`,
so that the files of an earlier prepare step can be reused by extracting them into `generated/`.
Otherwise, members that exist already are reused.
Use `jbr prepare -f` to force all files to be generated again.

The expected results are the CSV files of FedShop, which do not distinguish IRIs from literals,
and which format numbers as Virtuoso does, such as `10000.0` for a decimal that other engines may serialize as `10000.00`.
They are not compared to the results of the run step.

### 5. Run the experiment

Once the experiment has been fully configured and prepared, you can run it:

```bash
$ jbr run
```

Once the run step completes, results will be present in the `output/` directory.

## Output

The following output is generated after an experiment has run.

`output/query-times.csv`: The aggregated results per query instance of [`sparql-benchmark-runner`](https://github.com/comunica/sparql-benchmark-runner.js),
where `name` is the query template and `id` the instance.

`output/query-results-raw.json`: The results of each execution of each query.

`output/logs/load-time.csv`: The time in milliseconds to start the sources and the federation engine.

## Configuration

The default generated configuration file (`jbr-experiment.json`) for this experiment looks as follows:

```json
{
  "@context": [
    "https://linkedsoftwaredependencies.org/bundles/npm/jbr/^6.0.0/components/context.jsonld",
    "https://linkedsoftwaredependencies.org/bundles/npm/@jbr-experiment/fedshop/^6.0.0/components/context.jsonld"
  ],
  "@id": "urn:jbr:my-experiment",
  "@type": "ExperimentFedShop",
  "zenodoRecord": "12204740",
  "batch": 0,
  "queries": [ "q01", "q02", "q03", "q04", "q05", "q06", "q07", "q08", "q09", "q10", "q11", "q12" ],
  "queryInstances": 10,
  "endpointUrl": "http://localhost:3001/sparql",
  "endpointUrlExternal": "http://localhost:3001/sparql",
  "sourceUrlsExternal": [],
  "sourceStartConcurrency": 1,
  "queryRunnerReplication": 3,
  "queryRunnerWarmupRounds": 1,
  "queryRunnerRequestDelay": 0,
  "queryRunnerEndpointAvailabilityCheckTimeout": 1000,
  "queryRunnerUrlParams": {},
  "hookSparqlEndpoint": {
    "@id": "urn:jbr:my-experiment:hookSparqlEndpoint",
    "@type": "HookNonConfigured"
  },
  "hookSparqlEndpointSources": {
    "@id": "urn:jbr:my-experiment:hookSparqlEndpointSources",
    "@type": "HookNonConfigured"
  }
}
```

Any config changes require re-running the prepare step.

### Configuration fields

* `zenodoRecord`: The Zenodo record of FedShop to download from.
* `batch`: The batch, from 0 to 9, which determines the federation members: batch `b` has `10 * (b + 1)` vendors and as many rating sites.
* `queries`: The query templates to include. Defaults to all 12.
* `queryInstances`: The number of instances of each query template to include, from 1 to 10. The first instances are taken.
* `endpointUrl`: URL through which the SPARQL endpoint of the `hookSparqlEndpoint` hook will be exposed.
* `endpointUrlExternal`: URL to check if the SPARQL endpoint of the `hookSparqlEndpoint` hook is available. Defaults to `endpointUrl`.
* `sourceUrlsExternal`: URLs to check if each source of `hookSparqlEndpointSources` is available, by index.
* `sourceStartConcurrency`: The maximum number of sources that are starting at the same time. Starting sources one by one avoids that they compete for resources while loading their data, but takes longer.
* `queryRunnerReplication`: Number of replication runs for [`sparql-benchmark-runner`](https://github.com/comunica/sparql-benchmark-runner.js).
* `queryRunnerWarmupRounds`: Number of warmup runs for [`sparql-benchmark-runner`](https://github.com/comunica/sparql-benchmark-runner.js).
* `queryRunnerRequestDelay`: Delay between requests in milliseconds.
* `queryRunnerEndpointAvailabilityCheckTimeout`: Timeout in milliseconds of each check if the SPARQL endpoint is available.
* `queryRunnerUrlParams`: A JSON record of string mappings containing URL parameters that will be passed to the SPARQL endpoint.
* `queryTimeoutFallback`: An optional timeout value for a single query in milliseconds, to be used as fallback in case the SPARQL endpoint hook's timeout fails. This should always be higher than the timeout value configured in the SPARQL endpoint hook.
* `queryRunnerCountersUrl`: An optional URL of a JSON object of numeric counters, such as the bytes that a proxy between the federation engine and the sources passed on. The query runner reads it before and after each query, and adds the difference of each counter to `query-times.csv`, as its mean over the executions, with its minimum, maximum and standard deviation.

## License

jbr.js is written by [Ruben Taelman](http://www.rubensworks.net/).

This code is copyrighted by [Ghent University – imec](http://idlab.ugent.be/)
and released under the [MIT license](http://opensource.org/licenses/MIT).
