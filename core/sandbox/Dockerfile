# The base of every sandbox. Built by "pnpm harness sandbox.setup", with no files from the project.
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && mkdir /work \
  && chown node:node /work
ENV CI=true NO_COLOR=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_ENABLE_AUTO_PIN=0
USER node
WORKDIR /work
