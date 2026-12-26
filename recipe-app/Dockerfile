FROM node:22-bookworm-slim
# ffmpeg and yt-dlp let Larder read recipes from videos. Rebuild now and then: yt-dlp needs updates as sites change.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3-pip ca-certificates \
  && pip install --no-cache-dir --break-system-packages "yt-dlp[default]" && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
RUN mkdir /data && chown node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
