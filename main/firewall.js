'use strict';
// Požarni zid Windows: tablica se lahko poveže samo, če Windows dovoli dohodne povezave na vrata tablice.
// Ob prvem zagonu Windows vpraša sam; če uporabnik okno zapre ali je omrežje "javno", nastane pravilo,
// ki Playout blokira. Tu preverimo stanje in (z dovoljenjem skrbnika) pravila popravimo.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const RULE = 'Playout tablica';

function ps(script, timeout = 15000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout }, (err, stdout) => resolve(err ? null : String(stdout || '')));
  });
}

/** Stanje: ok = naše pravilo obstaja in ni blokade za program. */
async function status(exe, port) {
  if (process.platform !== 'win32') return { supported: false, ok: true };
  const q = (s) => s.replace(/'/g, "''");
  const out = await ps(`
$ErrorActionPreference='SilentlyContinue'
$exe='${q(exe)}'
$allow = @(Get-NetFirewallRule -DisplayName '${RULE}' | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Allow' }).Count
$block = 0
foreach ($f in @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -eq $exe })) {
  $r = $f | Get-NetFirewallRule
  if ($r.Enabled -eq 'True' -and $r.Action -eq 'Block' -and $r.Direction -eq 'Inbound') { $block++ }
}
$prof = @(Get-NetConnectionProfile | ForEach-Object { $_.NetworkCategory.ToString() }) -join ','
Write-Output ("{0}|{1}|{2}" -f $allow, $block, $prof)
`);
  if (out == null) return { supported: true, ok: false, unknown: true };
  const [allow, block, prof] = out.trim().split('|');
  return { supported: true, ok: Number(allow) > 0 && Number(block) === 0, allow: Number(allow) || 0, block: Number(block) || 0, profiles: (prof || '').split(',').filter(Boolean), port };
}

/** Odstrani blokade za program in doda dovoljenje (vpraša za skrbniške pravice, UAC). */
function fix(exe, port) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const file = path.join(os.tmpdir(), 'playout-pozarni-zid.cmd');
  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    `netsh advfirewall firewall delete rule name=all program="${exe}" dir=in`,
    `netsh advfirewall firewall delete rule name="${RULE}"`,
    `netsh advfirewall firewall add rule name="${RULE}" dir=in action=allow protocol=TCP localport=${port} profile=any enable=yes`,
    `netsh advfirewall firewall add rule name="${RULE}" dir=in action=allow program="${exe}" profile=any enable=yes`,
  ];
  fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
  const q = (s) => s.replace(/'/g, "''");
  return ps(`$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','"${q(file)}"' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; Write-Output $p.ExitCode`, 120000)
    .then((out) => out != null);
}

module.exports = { status, fix, RULE };
