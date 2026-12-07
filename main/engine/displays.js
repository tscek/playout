'use strict';
// Seznam zaslonov, kot jih vidi CasparCG.
//
// CasparCG izbere zaslon po zaporedni številki iz Windows funkcije
// EnumDisplayDevices. Ta vrstni red se ne ujema nujno s številkami v
// Windows nastavitvah, zato ga preberemo z istim klicem kot CasparCG in
// vsakemu zaslonu dodamo položaj, ločljivost in ime monitorja.

const { execFile } = require('child_process');

const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class PlayoutDisplay {
  public int index; public string device; public string adapter; public string monitor; public string monitorId;
  public bool active; public bool primary;
  public int x; public int y; public int width; public int height; public int hz;
}
public static class PlayoutDisp {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields; public int dmPositionX; public int dmPositionY;
    public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight;
    public int dmDisplayFlags; public int dmDisplayFrequency;
    public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType;
    public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern bool EnumDisplayDevices(string lpDevice, uint iDevNum, ref DISPLAY_DEVICE lpDisplayDevice, uint dwFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern bool EnumDisplaySettings(string deviceName, int modeNum, ref DEVMODE devMode);
  [DllImport("user32.dll")]
  static extern bool SetProcessDPIAware();

  // Isti klic in isti vrstni red kot v CasparCG (screen_consumer.cpp).
  public static PlayoutDisplay[] List() {
    SetProcessDPIAware();
    var list = new List<PlayoutDisplay>();
    for (uint n = 0; ; n++) {
      var d = new DISPLAY_DEVICE(); d.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
      if (!EnumDisplayDevices(null, n, ref d, 0)) break;
      var m = new DEVMODE(); m.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      bool hasMode = EnumDisplaySettings(d.DeviceName, -1, ref m);
      var mon = new DISPLAY_DEVICE(); mon.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
      bool hasMon = EnumDisplayDevices(d.DeviceName, 0, ref mon, 0);
      string monName = hasMon ? mon.DeviceString : "";
      string monId = hasMon ? mon.DeviceID : "";
      list.Add(new PlayoutDisplay {
        index = (int)n, device = d.DeviceName, adapter = d.DeviceString, monitor = monName, monitorId = monId,
        active = ((d.StateFlags & 1) != 0) && hasMode && m.dmPelsWidth > 0,
        primary = (d.StateFlags & 4) != 0,
        x = m.dmPositionX, y = m.dmPositionY, width = m.dmPelsWidth, height = m.dmPelsHeight,
        hz = m.dmDisplayFrequency
      });
    }
    return list.ToArray();
  }
}
"@
$conn = @()
try {
  $conn = @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorConnectionParams -ErrorAction Stop | ForEach-Object {
    @{ id = (($_.InstanceName -split '\\')[1]); tech = [int64]$_.VideoOutputTechnology }
  })
} catch { }
ConvertTo-Json -InputObject @{ displays = @([PlayoutDisp]::List()); conn = $conn } -Compress -Depth 4
`;

// Vgrajen zaslon prenosnika (Windows: VideoOutputTechnology INTERNAL ali vgrajen DisplayPort/UDI).
const INTERNAL_TECH = new Set([0x80000000, -0x80000000, 11, 13]);
/** Vsakemu zaslonu doda internal: true, če je to zaslon prenosnika. */
function markInternal(list, conn) {
  const arr = Array.isArray(conn) ? conn : conn ? [conn] : [];
  const internalIds = new Set(arr.filter((c) => c && INTERNAL_TECH.has(Number(c.tech))).map((c) => String(c.id || '').toUpperCase()));
  for (const d of list) {
    const hw = String(d.monitorId || '').split('\\')[1] || '';
    d.internal = !!hw && internalIds.has(hw.toUpperCase());
  }
  return list;
}

/**
 * Rezervni seznam iz Electrona, če PowerShell ne deluje. Predpostavi, da je
 * prvi zaslon v seznamu Windows glavni zaslon na položaju 0,0 (običajno), zato
 * uporabi zaslon #0 in okno premakne na fizične koordinate izbranega zaslona.
 */
function fromElectron(electronScreen) {
  const primaryId = electronScreen.getPrimaryDisplay().id;
  return electronScreen.getAllDisplays().map((d, i) => {
    const r = typeof electronScreen.dipToScreenRect === 'function' ? electronScreen.dipToScreenRect(null, d.bounds) : d.bounds;
    return {
      index: 0,
      offsetX: r.x,
      offsetY: r.y,
      device: `electron:${d.id}`,
      adapter: '',
      monitor: d.label || `Zaslon ${i + 1}`,
      active: true,
      primary: d.id === primaryId,
      internal: !!d.internal,
      x: r.x, y: r.y, width: r.width, height: r.height,
      hz: Math.round(d.displayFrequency || 0),
      approx: true,
    };
  });
}

function listDisplays(electronScreen) {
  if (process.platform !== 'win32') {
    // Za razvoj na drugih sistemih: en navidezni zaslon.
    return Promise.resolve([
      { index: 0, device: 'DEV', adapter: 'Razvojni zaslon', monitor: 'Razvoj', active: true, primary: true,
        x: 0, y: 0, width: 1920, height: 1080, hz: 60 },
    ]);
  }
  return new Promise((resolve, reject) => {
    // -EncodedCommand: skripta gre v base64, da je Windows ne pokvari pri narekovajih.
    const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        let list = null;
        let problem = '';
        if (err) {
          problem = `${err.message} ${String(stderr || '').trim()}`.trim();
        } else {
          try {
            const parsed = JSON.parse(stdout.trim() || '{}');
            const raw = Array.isArray(parsed) ? parsed : parsed.displays || [];
            const all = Array.isArray(raw) ? raw : [raw];
            list = markInternal(all, parsed.conn).filter((d) => d.active);
            if (!list.length) problem = 'PowerShell ni vrnil nobenega zaslona';
          } catch (e) {
            problem = `Nepričakovan odgovor PowerShell: ${String(stdout).slice(0, 200)}`;
          }
        }
        if (list && list.length) {
          // Dodatno: Electron ve, kateri zaslon je vgrajen (prenosnik). Primerjamo po položaju.
          if (electronScreen) {
            try {
              for (const e of electronScreen.getAllDisplays()) {
                if (!e.internal) continue;
                const r = typeof electronScreen.dipToScreenRect === 'function' ? electronScreen.dipToScreenRect(null, e.bounds) : e.bounds;
                for (const d of list) if (d.x === r.x && d.y === r.y) d.internal = true;
              }
            } catch { /* ni pomembno */ }
          }
          return resolve(list);
        }
        if (electronScreen) {
          const fb = fromElectron(electronScreen);
          fb.problem = problem;
          return resolve(fb);
        }
        reject(new Error(problem));
      }
    );
  });
}

function describeDisplay(d) {
  const name = d.monitor && d.monitor !== 'Generic PnP Monitor' ? d.monitor : d.adapter;
  const prim = (d.primary ? ', glavni' : '') + (d.internal ? ', zaslon prenosnika' : '');
  if (d.approx) return `${d.monitor} – ${d.width}×${d.height} (položaj ${d.x}, ${d.y}${prim})`;
  return `${name} – ${d.width}×${d.height} @ ${d.hz} Hz (položaj ${d.x}, ${d.y}${prim})`;
}

module.exports = { listDisplays, describeDisplay, markInternal };
