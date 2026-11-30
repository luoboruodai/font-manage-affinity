'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const test = require('node:test');

const root = path.join(__dirname, '..');
const enabled = process.platform === 'win32' && process.env.CI === 'true';

async function until(read, message, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw Error(typeof message === 'function' ? message() : message);
}

async function unusedPort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('installed Windows launcher opens the real panel and saves before native and panel close', {
  skip: !enabled && 'Requires Windows CI with published native binaries and WebView2',
  timeout: 240000
}, async t => {
  const { chromium } = require('playwright');
  console.log(execFileSync('powershell.exe', ['-NoProfile', '-File', path.join(__dirname, 'ensure-webview2.ps1')], {
    env: process.env, encoding: 'utf8', timeout: 120000
  }).trim());
  console.log('Published WebView2 loaders', fs.readdirSync(path.join(root, 'dist', 'win'), { recursive: true })
    .filter(name => /WebView2Loader\.dll$/i.test(name)));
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

  let launcher, browser;
  t.after(async () => {
    await browser?.close().catch(() => {});
    if (launcher?.exitCode === null) {
      try { execFileSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  });

  for (const useNativeClose of [true, false]) {
    const port = await unusedPort();
    launcher = spawn('cmd.exe', ['/d', '/c', '"Font Manage.cmd"'], {
      cwd: installed,
      windowsVerbatimArguments: true,
      env: { ...env, LOCALAPPDATA: process.env.LOCALAPPDATA, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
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
    await until(async () => {
      try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; } catch { return false; }
    }, () => {
      const processes = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "Get-Process -Name font-workspace,msedgewebview2 -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,MainWindowTitle,Path | ConvertTo-Json -Compress"],
      { encoding: 'utf8', timeout: 10000 });
      return 'Native WebView2 did not initialize\n' + output + '\n' + processes;
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = await until(() => browser.contexts().flatMap(context => context.pages()).find(page => page.url() === url),
      'Native WebView2 did not load the installed UI');
    await page.waitForFunction(() => window.__fontManage && window.__fontManage.results > 0);
    await page.locator('.font-row img[src^="data:image/png"]').first().waitFor();
    const text = useNativeClose ? 'Native close 0123' : 'Panel close 0123';
    await page.locator('#preview-text').fill(text);
    if (useNativeClose) {
      execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "$ErrorActionPreference='Stop'; $app=Get-Process -Name font-workspace | Where-Object { $_.Path -eq (Join-Path $env:LOCALAPPDATA 'Font Manage/font-workspace.exe') }; if(-not $app -or -not $app.CloseMainWindow()){throw 'Native close failed'}"],
      { env, timeout: 10000, encoding: 'utf8' });
    } else {
      await page.locator('#close').click({ noWaitAfter: true });
    }
    await until(() => launcher.exitCode !== null || launcher.signalCode !== null, `Close timed out\n${output}`, 10000);
    const result = await exited;
    assert.equal(result[0], 0, output);
    assert.ok(!fs.existsSync(lock), 'Workspace lock should be removed on close');
    const settings = JSON.parse(fs.readFileSync(path.join(data, 'workspace-settings.json'), 'utf8'));
    assert.equal(settings.customTexts.latin, text);
    assert.ok(fs.existsSync(path.join(data, 'window-win.json')), 'Native window placement should be saved');
    await browser.close();
    browser = null;
  }
});
