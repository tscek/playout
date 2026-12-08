'use strict';
// Pregled posnetkov (ločljivost, kodek, bitna globina, hitrost sličic) z ffmpeg in pretvorba
// težkih posnetkov v lahek 1080p H.264, ki ga motor predvaja brez težav tudi na prenosniku.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function ffmpegPath() {
  try {
    const p = require('ffmpeg-static');
    if (p) {
      // V nameščeni aplikaciji je program razpakiran poleg app.asar.
      const exe = p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
      if (fs.existsSync(exe)) return exe;
    }
  } catch { /* */ }
  // Rezerva: ffmpeg.exe, ki je priložen motorju CasparCG.
  try {
    if (process.resourcesPath) {
      const alt = path.join(process.resourcesPath, 'casparcg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
      if (fs.existsSync(alt)) return alt;
    }
  } catch { /* */ }
  return null;
}

/** Prebere podatke o posnetku iz izpisa "ffmpeg -i". */
function parseInfo(text) {
  const info = { codec: '', pixFmt: '', width: 0, height: 0, fps: 0, bitrateKbps: 0, duration: 0, alpha: false, profile: '' };
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  if (dur) info.duration = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]);
  const br = /bitrate:\s*(\d+)\s*kb\/s/.exec(text);
  if (br) info.bitrateKbps = Number(br[1]);
  const line = (text.split(/\r?\n/).find((l) => /Stream #\d+:\d+.*: Video: /.test(l) && !/attached pic/.test(l)) || '');
  if (!line) return info;
  const v = line.slice(line.indexOf('Video: ') + 7);
  info.codec = (/^(\w+)/.exec(v) || [])[1] || '';
  info.profile = (/^\w+\s*\(([^)]*)\)/.exec(v) || [])[1] || '';
  // deli, ločeni z vejicami na najvišjem nivoju oklepajev
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of v) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  parts.push(cur.trim());
  if (parts[1]) info.pixFmt = parts[1].split(/[\s(]/)[0];
  const wh = /(\d{2,5})x(\d{2,5})/.exec(parts.slice(1).join(','));
  if (wh) { info.width = Number(wh[1]); info.height = Number(wh[2]); }
  const fps = /([\d.]+)\s*fps/.exec(v) || /([\d.]+)\s*tbr/.exec(v);
  if (fps) info.fps = Number(fps[1]);
  info.alpha = /^(yuva|argb|rgba|bgra|abgr|gbrap|ya)/.test(info.pixFmt);
  return info;
}

/** Oceni posnetek glede na motor (fps kanala). level: ok | warn | bad. */
function evaluate(info, channelFps) {
  const issues = [];
  let level = 'ok';
  const bad = (t) => { issues.push(t); level = 'bad'; };
  const warn = (t) => { issues.push(t); if (level === 'ok') level = 'warn'; };
  if (!info.codec) return { level: 'warn', issues: ['Posnetka ni bilo mogoče prebrati'], convertible: false };
  if (info.width > 1920 || info.height > 1080) bad(`ločljivost ${info.width}×${info.height} (večja od 1080p)`);
  if (/^(hevc|h265)$/i.test(info.codec)) bad('kodek H.265/HEVC (zahteven za predvajanje)');
  else if (/^(av1|vp9)$/i.test(info.codec)) bad(`kodek ${info.codec.toUpperCase()} (zahteven za predvajanje)`);
  if (/(p10|p12|10le|12le|10be|12be)/.test(info.pixFmt)) bad('10-bitna barva');
  if (/^(prores|dnxhd|cfhd)$/i.test(info.codec) && !info.alpha) warn(`kodek ${info.codec} (velika datoteka, zahteven za disk)`);
  if (/422/.test(info.pixFmt) && !/^(prores|dnxhd)$/i.test(info.codec) && level !== 'bad') warn('barve 4:2:2 (iz kamere)');
  if (info.bitrateKbps > 60000) warn(`velik pretok ${Math.round(info.bitrateKbps / 1000)} Mb/s`);
  if (info.fps && channelFps) {
    const r = info.fps / channelFps;
    const okRatio = [0.5, 1, 2].some((k) => Math.abs(r - k) < 0.01);
    if (!okRatio) warn(`${+info.fps.toFixed(2)} sličic/s, projekt ima ${channelFps} (gibanje lahko trza)`);
  }
  return { level, issues, convertible: !info.alpha && level !== 'ok' };
}

function inspect(file) {
  return new Promise((resolve) => {
    const exe = ffmpegPath();
    if (!exe || !fs.existsSync(exe)) return resolve(null);
    let out = '';
    let p;
    try {
      p = spawn(exe, ['-hide_banner', '-i', file], { windowsHide: true });
    } catch {
      return resolve(null);
    }
    const t = setTimeout(() => { try { p.kill(); } catch { /* */ } }, 20000);
    p.stderr.on('data', (d) => { if (out.length < 200000) out += d.toString('utf8'); });
    p.on('error', () => { clearTimeout(t); resolve(null); });
    p.on('close', () => { clearTimeout(t); resolve(parseInfo(out)); });
  });
}

/**
 * Pretvori v 1080p H.264 (yuv420p, AAC 48 kHz) s hitrostjo sličic projekta.
 * onProgress(0..100). Vrne { promise, cancel }.
 */
function convert(src, dest, { fps = 25, duration = 0, onProgress = () => {} } = {}) {
  const exe = ffmpegPath();
  if (!exe) throw new Error('ffmpeg ni na voljo');
  const tmp = `${dest}.pretvarjam`;
  const args = ['-y', '-hide_banner', '-nostdin', '-i', src,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', `scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=${fps},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high', '-g', String(Math.round(fps * 2)),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', '-f', 'mp4', '-progress', 'pipe:1', '-nostats', tmp];
  const p = spawn(exe, args, { windowsHide: true });
  let errTail = '';
  let cancelled = false;
  p.stderr.on('data', (d) => { errTail = (errTail + d.toString('utf8')).slice(-2000); });
  p.stdout.on('data', (d) => {
    const m = /out_time_(?:ms|us)=(\d+)/.exec(d.toString('utf8'));
    if (m && duration > 0) onProgress(Math.min(99, Math.floor((Number(m[1]) / 1e6 / duration) * 100)));
  });
  const promise = new Promise((resolve, reject) => {
    p.on('error', reject);
    p.on('close', (code) => {
      if (cancelled) {
        fs.rm(tmp, { force: true }, () => {});
        return reject(new Error('Pretvorba preklicana'));
      }
      if (code !== 0) {
        fs.rm(tmp, { force: true }, () => {});
        return reject(new Error(`ffmpeg je končal z napako ${code}: ${errTail.split(/\r?\n/).filter(Boolean).slice(-2).join(' ')}`));
      }
      try {
        fs.renameSync(tmp, dest);
      } catch (e) {
        return reject(e);
      }
      onProgress(100);
      resolve(dest);
    });
  });
  return { promise, cancel: () => { cancelled = true; try { p.kill(); } catch { /* */ } } };
}

module.exports = { ffmpegPath, parseInfo, evaluate, inspect, convert };
