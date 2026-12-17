# Courierr: plain Node, no packages, no build step.
FROM node:24-alpine
WORKDIR /app
COPY package.json LICENSE README.md ./
COPY src ./src
ENV NODE_ENV=production DATA_DIR=/data
# What it remembers (the library index, where the activity log and Seerr were, the status sensor): a volume, owned by
# the image's non-root user (uid 1000)
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
# No port: the healthcheck reads the status file Courierr writes every 30 s
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 CMD ["node", "/app/src/health.mjs"]
CMD ["node", "src/main.mjs"]
