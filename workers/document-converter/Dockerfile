FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libreoffice-writer=4:7.4.7-1+deb12u14 \
    fonts-liberation2=2.1.5-1 fonts-dejavu-core=2.37-6 python3-lxml python3-uno \
 && rm -rf /var/lib/apt/lists/*

ENV HOME=/tmp TMPDIR=/tmp SAL_USE_VCLPLUGIN=svp
WORKDIR /converter
COPY converter.py .
USER 65534:65534
ENTRYPOINT ["timeout", "-k", "2s", "60s", "/usr/bin/python3", "/converter/converter.py"]
