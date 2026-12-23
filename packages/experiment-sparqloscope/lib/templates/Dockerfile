# The QLever version of the Sparqloscope paper, as later versions reject some of the placeholder queries
FROM adfreiburg/qlever:commit-bb1bb54@sha256:c27c1dd956433c32ac7cc21dc2aa71f7eb15e0b9384f264bcdd6c831e8c230da

USER root
WORKDIR /sparqloscope
ADD https://raw.githubusercontent.com/ad-freiburg/sparqloscope/61ad92f7ae3de202580ab6112aa4f08001990f56/generate-benchmark.py .
ADD https://raw.githubusercontent.com/ad-freiburg/sparqloscope/61ad92f7ae3de202580ab6112aa4f08001990f56/query-templates.yaml .
COPY generate.sh .

ENTRYPOINT [ "bash", "/sparqloscope/generate.sh" ]
