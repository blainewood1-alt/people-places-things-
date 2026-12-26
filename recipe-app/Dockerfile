FROM node:24-trixie-slim
# ffmpeg and yt-dlp let Larder read recipes from videos. curl-cffi is what lets yt-dlp read most Instagram posts.
# yt-dlp has its own folder that the app may write to, because it updates itself every day (server/update.js).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3-venv ca-certificates && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/yt && /opt/yt/bin/pip install --no-cache-dir "yt-dlp[default,curl-cffi]" && chown -R node /opt/yt
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 YTDLP_PATH=/opt/yt/bin/yt-dlp YTDLP_PIP=/opt/yt/bin/pip
RUN mkdir /data && chown node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
