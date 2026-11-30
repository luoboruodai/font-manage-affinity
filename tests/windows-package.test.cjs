'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const test = require('node:test');

const root = path.join(__dirname, '..');
const enabled = process.platform === 'win32' && process.env.CI === 'true';
const hash = text => createHash('sha256').update(text).digest('hex');

async function until(read, message, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw Error(typeof message === 'function' ? message() : message);
}

const closeDriver = `
(() => {
  const timer = setInterval(() => {
    const image = document.querySelector('.font-row img[src^="data:image/png"]');
    if (!window.__fontManage || !image?.complete || !image.naturalWidth) return;
    clearInterval(timer);
    setTimeout(() => {
      const input = document.querySelector('#preview-text');
      input.value = 'Panel close 0123';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#close').click();
    }, 5000);
  }, 100);
})();
`;

test('installed Windows launcher renders in its native window and saves before native and driven panel close', {
  skip: !enabled && 'Requires Windows CI with published native binaries and WebView2',
  timeout: 240000
}, async t => {
  console.log(execFileSync('powershell.exe', ['-NoProfile', '-File', path.join(__dirname, 'ensure-webview2.ps1')], {
    env: process.env, encoding: 'utf8', timeout: 120000
  }).trim());
  for (const name of ['font-engine.exe', 'font-workspace.exe']) {
    assert.ok(fs.existsSync(path.join(root, 'dist', 'win', name)), `Missing ${name}`);
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'font-manage-windows-'));
  const stage = path.join(scratch, 'unpacked release');
  const local = path.join(scratch, 'local');
  const roaming = path.join(scratch, 'roaming');
  const installed = path.join(local, 'Font Manage');
  const data = path.join(roaming, 'Font Manage');
  const lock = path.join(data, 'workspace.lock');
  const installedUI = path.join(installed, 'web', 'app.js');
  const originalUI = fs.readFileSync(path.join(root, 'web', 'app.js'));
  let launcher;
  t.after(() => {
    if (launcher?.exitCode === null) {
      try { execFileSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    if (fs.existsSync(installedUI)) fs.writeFileSync(installedUI, originalUI);
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  });
  fs.mkdirSync(path.join(stage, 'dist'), { recursive: true });
  fs.cpSync(path.join(root, 'dist', 'win'), path.join(stage, 'dist', 'win'), { recursive: true });
  for (const dir of ['server', 'web', 'config', 'scripts', 'src']) {
    fs.cpSync(path.join(root, dir), path.join(stage, dir), { recursive: true });
  }
  for (const name of ['package.json', 'README.md', 'README.zh-CN.md', 'LICENSE']) {
    if (fs.existsSync(path.join(root, name))) fs.copyFileSync(path.join(root, name), path.join(stage, name));
  }
  fs.copyFileSync(path.join(root, 'scripts', 'install-windows.bat'), path.join(stage, 'install-windows.bat'));
  const env = { ...process.env, LOCALAPPDATA: local, APPDATA: roaming, CI: 'true', FONT_MANAGE_DISABLE_HOST: '1' };
  const installerOutput = execFileSync('cmd.exe', ['/d', '/c', 'install-windows.bat'], {
    cwd: stage, env, encoding: 'utf8', timeout: 30000
  });
  assert.ok(fs.existsSync(path.join(installed, 'font-workspace.exe')), installerOutput);
  assert.ok(fs.existsSync(path.join(installed, 'font-engine.exe')), installerOutput);
  assert.ok(fs.existsSync(path.join(installed, 'scripts', 'start.cjs')), installerOutput);
  assert.ok(!fs.existsSync(path.join(installed, 'dist', 'win')), 'Exercise root-level installed binaries');
  assert.equal(hash(fs.readFileSync(installedUI)), hash(originalUI));

  for (const useNativeClose of [true, false]) {
    if (!useNativeClose) {
      assert.ok(installedUI.startsWith(scratch + path.sep));
      fs.appendFileSync(installedUI, closeDriver);
      console.log('Panel close uses a fixed test driver appended only to the isolated installed copy.');
    }
    launcher = spawn('cmd.exe', ['/d', '/c', '"Font Manage.cmd"'], {
      cwd: installed,
      windowsVerbatimArguments: true,
      env: { ...env, LOCALAPPDATA: process.env.LOCALAPPDATA },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    launcher.stdout.on('data', chunk => { output += chunk; });
    launcher.stderr.on('data', chunk => { output += chunk; });
    const exited = once(launcher, 'exit');
    const url = await until(() => {
      if (launcher.exitCode !== null) throw Error(`Installed launcher exited early\n${output}`);
      try { return JSON.parse(fs.readFileSync(lock, 'utf8')).url || false; } catch { return false; }
    }, 'Installed launcher did not start its service');
    const bootstrap = await (await fetch(url + 'api/bootstrap')).json();
    assert.ok(bootstrap.fonts.length > 50);
    assert.ok(bootstrap.fonts.some(font => font.id === 'ArialMT'));
    const metrics = await until(async () => {
      if (launcher.exitCode !== null) throw Error(`Panel exited before drawing real previews\n${output}`);
      const value = await (await fetch(url + 'api/metrics')).json();
      return value.previewCache > 0 ? value : false;
    }, () => 'The installed WebView2 panel did not request real font previews\n' + output);
    console.log('Native panel requested real previews', metrics.previewCache);
    const shellEnv = { ...env, FONT_MANAGE_TEST_SHELL: path.join(installed, 'font-workspace.exe') };
    const shell = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "$ErrorActionPreference='Stop'; $app=@(Get-Process -Name font-workspace | Where-Object { $_.Path -eq $env:FONT_MANAGE_TEST_SHELL }); if($app.Count -ne 1 -or $app[0].MainWindowHandle -eq 0){throw 'Expected one visible installed native shell'}; $app[0] | Select-Object Id,MainWindowTitle,Path | ConvertTo-Json -Compress"],
    { env: shellEnv, encoding: 'utf8', timeout: 10000 }));
    assert.equal(shell.MainWindowTitle, 'Font Manage');
    console.log('Native shell', shell.Id, shell.MainWindowTitle);

    if (useNativeClose) {
      const yahei = bootstrap.fonts.filter(font => /YaHei/i.test(font.family));
      console.log('Windows YaHei faces', yahei.map(({ id, family, style }) => ({ id, family, style })));
      assert.ok(yahei.some(font => font.id === 'MicrosoftYaHei'),
        'TTC PostScript name must prefer canonical English name records: ' + JSON.stringify(yahei.map(font => font.id)));
      const cjk = await (await fetch(url + 'api/preview?' + new URLSearchParams({
        id: 'MicrosoftYaHei', text: '简体中文之美', size: 28, width: 360
      }))).json();
      assert.equal(cjk.loadError, null, JSON.stringify(cjk));
      assert.ok(cjk.png, 'Installed engine must render the actual YaHei face');
      assert.deepEqual(cjk.missing, []);
      execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `$ErrorActionPreference='Stop'; $app=Get-Process -Id ${shell.Id}; if($app.Path -ne $env:FONT_MANAGE_TEST_SHELL -or -not $app.CloseMainWindow()){throw 'Native close failed'}`],
      { env: shellEnv, timeout: 10000, encoding: 'utf8' });
    }
    await until(() => launcher.exitCode !== null || launcher.signalCode !== null, () => `Close timed out\n${output}`, 15000);
    const result = await exited;
    assert.equal(result[0], 0, output);
    assert.ok(!fs.existsSync(lock), 'Workspace lock should be removed on close');
    const settings = JSON.parse(fs.readFileSync(path.join(data, 'workspace-settings.json'), 'utf8'));
    assert.equal(settings.language, 'latin');
    assert.equal(settings.customTexts.latin, useNativeClose ? undefined : 'Panel close 0123');
    const placement = JSON.parse(fs.readFileSync(path.join(data, 'window-win.json'), 'utf8'));
    assert.ok(placement.width >= 400 && placement.height >= 540, 'Native window placement should be saved');
    console.log(useNativeClose ? 'Original installed panel native close passed.' : 'Driven panel edit and close passed.');
  }
  fs.writeFileSync(installedUI, originalUI);
  assert.equal(hash(fs.readFileSync(installedUI)), hash(originalUI));
  assert.equal(hash(fs.readFileSync(path.join(root, 'web', 'app.js'))), hash(originalUI));
});
