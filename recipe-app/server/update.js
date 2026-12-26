import { execFile } from 'node:child_process';

// Instagram and others change often, and an old yt-dlp stops working. Only the Docker image sets YTDLP_PIP.
const pip = process.env.YTDLP_PIP;
const update = () => execFile(pip, ['install', '--quiet', '--no-cache-dir', '--disable-pip-version-check', '--upgrade', 'yt-dlp[default,curl-cffi]'], { timeout: 300000 },
  (e) => { if (e) console.error('yt-dlp could not be updated. Trying again tomorrow.'); });
export function keepYtdlpFresh() {
  if (!pip) return;
  setTimeout(update, 30000).unref();
  setInterval(update, 24 * 3600e3).unref();
}
