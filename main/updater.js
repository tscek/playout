'use strict';
// Posodobitve iz aplikacije: pogleda zadnjo izdajo na GitHubu, prenese namestitveni program in ga zažene.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const RELEASES = 'https://api.github.com/repos/tscek/playout/releases?per_page=10';

function parseVer(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function newer(a, b) {
  const x = parseVer(a);
  const y = parseVer(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

class Updater {
  constructor({ net, currentVersion, onChange = () => {} }) {
    this.net = net;
    this.current = currentVersion;
    this.onChange = onChange;
    this.state = { status: 'idle', current: currentVersion }; // idle|checking|none|available|downloading|ready|error
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
    return this.state;
  }

  async check() {
    if (this.state.status === 'downloading') return this.state;
    this._set({ status: 'checking', error: '' });
    try {
      const res = await this.net.fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Playout-app' } });
      if (!res.ok) throw new Error(`GitHub je vrnil ${res.status}`);
      const list = await res.json();
      const rel = (Array.isArray(list) ? list : []).find((r) => !r.draft && parseVer(r.tag_name)
        && (r.assets || []).some((a) => /^Playout-Setup-.*\.exe$/i.test(a.name)));
      if (!rel) return this._set({ status: 'none', latest: '' });
      const asset = rel.assets.find((a) => /^Playout-Setup-.*\.exe$/i.test(a.name));
      const latest = rel.tag_name.replace(/^v/, '');
      const info = { latest, url: asset.browser_download_url, size: asset.size, assetName: asset.name, notesUrl: rel.html_url };
      return this._set({ status: newer(latest, this.current) ? 'available' : 'none', ...info });
    } catch (e) {
      return this._set({ status: 'error', error: `Preverjanje ni uspelo: ${e.message}` });
    }
  }

  /** Prenese namestitveni program. Vrne pot do datoteke. */
  async download() {
    if (this.state.status !== 'available' || !this.state.url) throw new Error('Ni nove verzije za prenos');
    const file = path.join(os.tmpdir(), this.state.assetName || 'Playout-Setup.exe');
    this._set({ status: 'downloading', progress: 0, error: '' });
    try {
      const res = await this.net.fetch(this.state.url, { headers: { 'User-Agent': 'Playout-app' } });
      if (!res.ok || !res.body) throw new Error(`prenos je vrnil ${res.status}`);
      const total = Number(res.headers.get('content-length')) || this.state.size || 0;
      const tmp = `${file}.part`;
      const out = fs.createWriteStream(tmp);
      let got = 0;
      let lastPct = -1;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          this._set({ progress: pct });
        }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
      if (total && got < total) throw new Error('prenos ni bil popoln');
      fs.renameSync(tmp, file);
      this._set({ status: 'ready', file, progress: 100 });
      return file;
    } catch (e) {
      this._set({ status: 'available', error: `Prenos ni uspel: ${e.message}` });
      throw e;
    }
  }

  /** Zažene namestitveni program (ločeno od aplikacije). Aplikacijo nato zapre klicatelj. */
  launchInstaller() {
    const file = this.state.file;
    if (!file || !fs.existsSync(file)) throw new Error('Namestitveni program ni prenesen');
    const child = spawn(file, [], { detached: true, stdio: 'ignore' });
    child.unref();
  }
}

module.exports = { Updater, newer, parseVer };
