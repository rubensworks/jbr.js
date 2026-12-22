#!/bin/bash
# Generates the Sparqloscope queries of /data/dataset.nt into /data/sparqloscope.benchmark.tsv
# Usage: generate.sh <memory>
set -euo pipefail

# The Python environment of the qlever CLI has all dependencies of Sparqloscope
python=/qlever/.local/share/pipx/venvs/qlever/bin/python
endpoint=http://localhost:7015

work=$(mktemp -d -p /data)
trap 'rm -rf "$work"' EXIT
cd "$work"

IndexBuilderMain -i index -f /data/dataset.nt -F nt

# The generator passes its intermediate results to QLever via SERVICE clauses
ServerMain -i index -p 7015 -m "$1" -s 24h -S 0 --cache-service-results true -a token &
server=$!
until curl -sf -o /dev/null "$endpoint?query=ASK%7B%7D"; do
  kill -0 "$server"
  sleep 1
done
curl -sf -o /dev/null "$endpoint?access-token=token&group-by-hash-map-enabled=true"

"$python" /sparqloscope/generate-benchmark.py \
  --query-templates /sparqloscope/query-templates.yaml \
  --sparql-endpoint "$endpoint" \
  --kg-name sparqloscope \
  --output-format tsv
mv sparqloscope.benchmark.tsv /data/
