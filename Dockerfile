# Courierr: plain Node, no npm packages, no build step.
FROM node:24-alpine
# ffmpeg and ffprobe for trimming tracks (TRIM_TRACKS: a lossless remux, -c copy): Alpine's own package, built for
# amd64 and arm64 and updated with the base image
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json LICENSE README.md ./
COPY src ./src
ENV NODE_ENV=production
# What it remembers (the Seerr and activity cursors, the library index, the status sensor, the status file): /config,
# owned by the image's non-root user (uid 1000). Mount a volume there to keep it across recreates; without one it lives
# in the container (README.md, "State"). No VOLUME line on purpose: an anonymous volume would outlive a recreate unseen.
RUN mkdir -p /config && chown node:node /config
USER node
# Its page and API (sign in with a Jellyfin administrator). The healthcheck reads the status file Courierr writes every 30 s
EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 CMD ["node", "/app/src/health.mjs"]
CMD ["node", "src/main.mjs"]
