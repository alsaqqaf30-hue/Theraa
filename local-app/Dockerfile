# THARAA | ثراء — local app image. Runs on your own computer only (see local-app/README.md).
FROM node:22-bookworm-slim
ENV NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The build needs no secrets or database; they are supplied when the container starts.
RUN APP_ENV=development pnpm build
EXPOSE 3000
ENTRYPOINT ["sh", "local-app/entrypoint.sh"]
