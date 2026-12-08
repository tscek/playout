'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseInfo, evaluate } = require('../main/mediacheck');
const { markInternal } = require('../main/engine/displays');
const { newer } = require('../main/updater');

test('pregled posnetkov: 4K HEVC 10-bit je težek, 1080p H.264 je v redu', () => {
  const heavy = parseInfo(`  Duration: 00:01:02.50, start: 0.000000, bitrate: 150000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv422p10le(tv, bt709), 3840x2160 [SAR 1:1 DAR 16:9], 149000 kb/s, 50 fps, 50 tbr, 50k tbn (default)`);
  assert.strictEqual(heavy.codec, 'hevc');
  assert.strictEqual(heavy.width, 3840);
  assert.strictEqual(heavy.fps, 50);
  assert.strictEqual(heavy.duration, 62.5);
  const e = evaluate(heavy, 25);
  assert.strictEqual(e.level, 'bad');
  assert.ok(e.convertible);
  const ok = parseInfo(`  Duration: 00:00:10.00, start: 0.000000, bitrate: 8000 kb/s
  Stream #0:0: Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 7800 kb/s, 25 fps, 25 tbr`);
  assert.strictEqual(evaluate(ok, 25).level, 'ok');
  assert.strictEqual(evaluate(ok, 50).level, 'ok'); // 25 v 50 je v redu
  const ntsc = { ...ok, fps: 29.97 };
  assert.strictEqual(evaluate(ntsc, 25).level, 'warn');
  const alpha = parseInfo('  Stream #0:0: Video: prores (4444) (ap4h / 0x68347061), yuva444p12le(tv), 1920x1080, 25 fps');
  assert.ok(alpha.alpha);
  assert.ok(!evaluate(alpha, 25).convertible); // prosojnosti ne pokvarimo
});

test('zaslon prenosnika se prepozna (WMI)', () => {
  const l = markInternal([{ monitorId: 'MONITOR\\AUO4D9A\\{x}\\0001' }, { monitorId: 'MONITOR\\BNQ78A7\\{x}\\0002' }],
    [{ id: 'AUO4D9A', tech: 2147483648 }, { id: 'BNQ78A7', tech: 10 }]);
  assert.deepStrictEqual(l.map((d) => d.internal), [true, false]);
});

test('posodobitve: primerjava verzij', () => {
  assert.ok(newer('0.21.0', '0.20.0'));
  assert.ok(!newer('0.20.0-b30', '0.20.0'));
  assert.ok(newer('1.0.0', '0.99.9'));
});
