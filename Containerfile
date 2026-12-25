# Image Deployer: hanya membawa runtime Bun + source.
# Semua command (git, bash, paket, nginx, podman, psql) dijalankan di host lewat nsenter,
# jadi container WAJIB jalan dengan: --privileged --pid=host --network=host
# (lihat deploy/deployer.service atau installer.sh).
FROM docker.io/oven/bun:1-debian

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile

COPY src ./src
COPY public ./public

ENV NODE_ENV=production \
    DEPLOYER_HOST_EXEC=1 \
    HOST=0.0.0.0 \
    PORT=3000

EXPOSE 3000
CMD ["bun", "run", "src/index.ts"]
