// Gets the words (caption, transcript) and pictures (cover, video frames) out of a social post.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { safeFetch, fetchPage } from './fetch.js';
import { decode, htmlToText, meta, pageTitle } from './extract.js';
import { UserError } from './errors.js';

const exec = promisify(execFile);
const HOSTS = {
  instagram: ['instagram.com', 'instagr.am'], tiktok: ['tiktok.com'],
  youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'], facebook: ['facebook.com', 'fb.watch', 'fb.com'],
};
export const PLATFORM_NAME = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook' };
export function platformOf(url) {
  let h; try { h = new URL(url).hostname.toLowerCase(); } catch { return null; }
  return Object.keys(HOSTS).find((p) => HOSTS[p].some((d) => h === d || h.endsWith('.' + d))) ?? null;
}

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
// YouTube needs a JavaScript runtime; Node is already here. Needs yt-dlp 2025.11 or newer.
// --ignore-config keeps a stray user config from changing behaviour; "--" stops a URL being read as an option.
const ytdlp = async (args, url, timeout) => (await exec(YTDLP, ['--ignore-config', '--js-runtimes', 'node', '--no-playlist', '--no-warnings', ...args, ...(url ? ['--', url] : [])], { timeout, maxBuffer: 64e6 })).stdout;
let hasYtdlp;
export async function ytdlpAvailable() {
  hasYtdlp ??= exec(YTDLP, ['--version'], { timeout: 20000 }).then(() => true, () => false);
  return hasYtdlp;
}

function vttToText(vtt) {
  const out = [];
  for (const line of vtt.split(/\r?\n/)) {
    if (/-->|^WEBVTT|^(Kind|Language|NOTE|STYLE)\b|^\d+$/.test(line)) continue;
    const t = decode(line.replace(/<[^>]+>/g, '')).trim();
    if (t && t !== out.at(-1)) out.push(t); // auto-captions repeat each line as it scrolls
  }
  return out.join(' ');
}
async function transcriptFrom(info) {
  const lang = (info.language ?? 'en').split('-')[0];
  for (const set of [info.subtitles, info.automatic_captions]) {
    const keys = Object.keys(set ?? {}).filter((k) => k !== 'live_chat');
    // Auto-captions list machine translations too, so only take the spoken language or English.
    const key = keys.find((k) => k === `${lang}-orig`) ?? keys.find((k) => k.startsWith(lang)) ?? keys.find((k) => k.startsWith('en') || k.startsWith('eng')) ?? (set === info.subtitles ? keys[0] : null);
    const track = key && set[key].find((t) => t.ext === 'vtt');
    if (!track) continue;
    try { const r = await safeFetch(track.url, { headers: info.http_headers ?? {} }); if (r.status === 200) return vttToText(r.body.toString('utf8')); } catch { /* try the next set */ }
  }
  return '';
}
/** Turns yt-dlp's description of a post into what the importer needs. */
export function fromInfo(info, transcript = '') {
  const parts = info._type === 'playlist' ? (info.entries ?? []).filter(Boolean) : [info];
  const cover = (x) => x.thumbnail ?? x.thumbnails?.at(-1)?.url ?? '';
  const mine = [info.channel, info.uploader_id, info.uploader].filter(Boolean).map(String);
  const comments = parts[0]?.comments ?? info.comments ?? [];
  const hasVideo = (x) => !!x.formats?.length;
  return {
    title: info.title ?? '', caption: info.description ?? parts[0]?.description ?? '', author: info.uploader ?? info.channel ?? '', image: cover(parts[0] ?? {}) || cover(info),
    // "Recipe in the comments": keep only what the creator wrote.
    comments: comments.filter((c) => mine.includes(String(c.author)) || mine.includes(String(c.author_id))).map((c) => c.text).filter(Boolean).slice(0, 10).join('\n\n'),
    // Carousels and photo posts: the recipe is often on the slides themselves.
    slides: parts.length > 1 || !hasVideo(parts[0] ?? {}) ? parts.map(cover).filter(Boolean).slice(0, 12) : [],
    transcript, duration: info.duration ?? 0, video: parts.length === 1 && hasVideo(parts[0]), info: parts.length === 1 ? info : null,
  };
}
async function viaYtdlp(url) {
  // Photo posts have no video formats, which isn't an error here.
  const info = JSON.parse(await ytdlp(['--skip-download', '--ignore-no-formats-error', '--dump-single-json'], url, 60000));
  return fromInfo(info, await transcriptFrom(info));
}

/** Says what went wrong in a way the cook can act on. */
export function explain(platform, stderr = '') {
  const name = PLATFORM_NAME[platform];
  if (/\b429\b|too many requests|rate-?limit/i.test(stderr)) return new UserError(`${name} is limiting requests from this server.`, 503, true);
  if (/not a bot/i.test(stderr)) return new UserError(`${name} wants proof that this server isn't a bot. Paste the description, or add screenshots or a screen recording.`, 502);
  if (/isn.t available to everyone|empty media response|login|log in|private|restricted|registered users/i.test(stderr)) return new UserError(`${name} only shows this post to people who are signed in. Paste the caption, or add screenshots or a screen recording.`, 502);
  if (/404|not found|no longer|removed|does not exist/i.test(stderr)) return new UserError('That post no longer exists.', 404);
  return null;
}

// Going gently keeps Instagram from limiting this server.
const GAP = { instagram: 15000 };
const lastTurn = {};
function turn(platform) {
  const gap = process.env.LARDER_TEST_GAP ? +process.env.LARDER_TEST_GAP : GAP[platform] ?? 0;
  const start = Math.max(Date.now(), (lastTurn[platform] ?? 0) + gap);
  lastTurn[platform] = start;
  return new Promise((r) => setTimeout(r, start - Date.now()));
}

/** Finds `"key":` in inline page data and reads the JSON value after it. */
function jsonAfter(html, marker) {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = html.indexOf('{', at + marker.length);
  let depth = 0, inStr = false;
  for (let i = start; i >= 0 && i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; }
    else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}

/** Reads the public page itself, for when yt-dlp isn't installed or a site has changed under it. */
export function readPost(platform, html, url) {
  const post = { title: pageTitle(html), caption: meta(html, 'og:description') || meta(html, 'description'), author: '', image: meta(html, 'og:image'), transcript: '', duration: 0, video: platform !== 'instagram' || /\/(reel|reels|tv)\//.test(url) };
  if (platform === 'youtube') {
    const d = jsonAfter(html, 'ytInitialPlayerResponse')?.videoDetails;
    if (d) Object.assign(post, { title: d.title, caption: d.shortDescription ?? '', author: d.author ?? '', duration: +d.lengthSeconds || 0 });
  } else if (platform === 'tiktok') {
    const raw = /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
    try {
      const item = JSON.parse(raw)?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
      if (item) Object.assign(post, { caption: item.desc ?? '', author: item.author?.nickname ?? '', image: item.video?.cover ?? post.image, duration: item.video?.duration ?? 0 });
    } catch { /* fall back to the meta tags */ }
  } else if (platform === 'instagram') {
    const cap = /<div class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/.exec(html)?.[1] ?? /<div class="Caption"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1];
    if (cap) post.caption = htmlToText(cap);
    post.author = /^(.*?) on Instagram/.exec(post.title)?.[1] ?? '';
    // og:description looks like: 12K likes, 80 comments - name on May 1: "caption"
    post.caption = /^[\s\S]{0,200}?:\s*["“]([\s\S]*)["”]\.?\s*$/.exec(post.caption)?.[1] ?? post.caption;
    post.image ||= decode(/<img[^>]+class="EmbeddedMediaImage"[^>]+src="([^"]+)"/.exec(html)?.[1] ?? '');
  }
  return post;
}
async function viaPage(platform, url) {
  if (platform === 'tiktok') {
    try {
      const page = readPost(platform, (await fetchPage(url)).html, url);
      if (page.caption) return page;
    } catch { /* use the public embed data below */ }
    const j = JSON.parse((await fetchPage(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`)).html);
    return { title: j.title ?? '', caption: j.title ?? '', author: j.author_name ?? '', image: j.thumbnail_url ?? '', transcript: '', duration: 0, video: true };
  }
  if (platform === 'instagram') {
    const m = /\/(p|reel|reels|tv)\/([\w-]+)/.exec(new URL(url).pathname);
    if (m) try {
      const post = readPost(platform, (await fetchPage(`https://www.instagram.com/p/${m[2]}/embed/captioned/`)).html, url);
      if (post.caption) return post;
    } catch { /* try the normal page */ }
  }
  const p = await fetchPage(url);
  return readPost(platform, p.html, p.url);
}

export async function fetchPost(url) {
  const platform = platformOf(url);
  let post = null, reason;
  await turn(platform);
  if (await ytdlpAvailable()) try { post = await viaYtdlp(url); } catch (e) {
    reason = explain(platform, e.stderr);
    if (reason?.retry) throw reason; // asking again another way straight after being limited only makes it worse
  }
  if (!post?.caption && !post?.transcript && !post?.slides?.length) try { post = { ...post, ...Object.fromEntries(Object.entries(await viaPage(platform, url)).filter(([, v]) => v)) }; } catch (e) { if (/blocked the request/.test(e.message)) reason ??= e; }
  if (!post || (!post.caption && !post.transcript && !post.slides?.length)) {
    if (reason) throw reason;
    throw new UserError(`${PLATFORM_NAME[platform]} didn't let the app read that post. It may be private, or need a login. Paste the caption, or add screenshots or a screen recording.`, 502);
  }
  return { transcript: '', caption: '', title: '', comments: '', slides: [], ...post, platform };
}

/** Stills spread across the clip, so on-screen ingredient lists can be read. */
export async function videoFrames(url, { count = 16, maxMinutes = 20, duration = 0, info = null } = {}) {
  if (duration > maxMinutes * 60 || !(await ytdlpAvailable())) return [];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'larder-'));
  try {
    // Reusing what was already fetched saves asking the site a second time.
    const known = path.join(dir, 'info.json');
    if (info) await fs.writeFile(known, JSON.stringify(info));
    await ytdlp(['--max-filesize', '150M', '-f', 'bv*[height<=720]/b[height<=720]/bv*/b', '-o', path.join(dir, 'clip.%(ext)s'), ...(info ? ['--load-info-json', known] : [])], info ? null : url, 180000);
    const clip = (await fs.readdir(dir)).find((f) => f.startsWith('clip.') && !f.endsWith('.part'));
    return clip ? await framesFrom(path.join(dir, clip), count) : [];
  } catch { return []; } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
// Only plain video files: playlist-style formats could point ffmpeg at other files on this machine.
const SAFE = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'];
export async function framesFrom(file, count = 16) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frames-'));
  try {
    const { stdout } = await exec('ffprobe', ['-v', 'error', ...SAFE, '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 30000 });
    const seconds = Math.max(1, parseFloat(stdout) || 1);
    await exec('ffmpeg', ['-v', 'error', ...SAFE, '-i', file, '-vf', `fps=${count / seconds},scale='min(768,iw)':-2`, '-frames:v', String(count), '-q:v', '4', path.join(dir, 'f%03d.jpg')], { timeout: 120000 });
    return await Promise.all((await fs.readdir(dir)).sort().map((f) => fs.readFile(path.join(dir, f))));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
