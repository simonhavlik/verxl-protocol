# The sandbox pi runs in for Verxl Code on the web and phone: one container per person, /workspace is their volume.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl git ripgrep python3 python3-pip python3-venv build-essential jq less unzip \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.5.2

WORKDIR /workspace
ENTRYPOINT ["pi"]
