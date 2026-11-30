'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { AffinityMCP, toolText } = require('./affinity-mcp.cjs');
const { affinityScript } = require('./affinity-script.cjs');

const exec = promisify(execFile);
const labels = {
  disconnected: '未连接', detecting: '正在检测 Affinity', 'starting-connector': '正在启动连接组件',
  connecting: '正在连接', connected: '已连接', 'host-not-running': 'Affinity 未运行',
  'waiting-host': '正在等待 Affinity 就绪', incompatible: '版本不兼容',
  'permission-denied': '权限不足', failed: '连接失败', reconnecting: '正在重连'
};

function selectionState(value) {
  const { document, documentId, count, font, editable, signature, canOutline, canRestore, restoreCount,
    restoreMode, selectionReason, selectionName, selectedCount } = value;
  const platformUnavailable = restoreMode === 'match' && process.platform !== 'darwin';
  return { document, documentId, count, font, editable, signature, canOutline,
    canRestore: !!canRestore && !platformUnavailable, restoreCount, restoreMode, selectedCount, selectionName,
    selectionReason: platformUnavailable ? '曲线字体匹配目前支持 macOS' : selectionReason };
}

class AffinityHost {
  constructor({ root, dataDir, getSettings = () => ({}), recognizeOutline, clientFactory = options => new AffinityMCP(options) }) {
    this.root = root;
    this.dataDir = dataDir;
    this.getSettings = getSettings;
    this.clientFactory = clientFactory;
    this.recognizeOutline = recognizeOutline;
    this.matchReview = null;
    this.changeNumber = 0;
    this.hostSource = fs.readFileSync(path.join(root, 'src', 'host.js'), 'utf8');
    this.state = {
      connected: false, status: 'disconnected', statusText: labels.disconnected,
      document: '', documentId: '', count: 0, font: '', editable: false,
      canOutline: false, canRestore: false, restoreCount: 0,
      signature: '', error: '', retryAt: 0, affinityCount: 0
    };
    this.affinityIDs = [];
    this.fontGeneration = 0;
    this.listedGeneration = -1;
    this.client = null;
    this.timer = null;
    this.busy = false;
    this.mutating = false;
    this.stopped = false;
    this.lastLaunch = 0;
  }

  start() { this.schedule(0); }

  snapshot() {
    return { ...this.state, affinityIDs: this.affinityIDs, retryAt: this.state.retryAt || undefined };
  }

  setStatus(status, patch = {}) {
    const previous = `${this.state.status}|${this.state.error}`;
    this.state = {
      ...this.state, ...patch, status, statusText: labels[status] || status,
      connected: status === 'connected', error: patch.error || ''
    };
    if (status !== 'connected') {
      this.state.count = 0;
      this.state.font = '';
      this.state.signature = '';
      this.state.editable = false;
      this.state.canOutline = false;
      this.state.canRestore = false;
      this.state.restoreCount = 0;
      this.state.restoreMode = '';
      this.state.selectedCount = 0;
      this.state.selectionReason = '';
      this.state.selectionName = '';
      this.matchReview = null;
    }
    const next = `${this.state.status}|${this.state.error}`;
    if (previous !== next) {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const detail = this.state.error ? ` · ${this.state.error}` : '';
      fs.appendFileSync(path.join(this.dataDir, 'affinity.log'), `${new Date().toISOString()} ${this.state.statusText}${detail}\n`);
    }
  }

  schedule(delay = 1000) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    if (delay > 0 && this.state.status !== 'connected') this.state.retryAt = Date.now() + delay;
    else this.state.retryAt = 0;
    this.timer = setTimeout(() => this.tick(), delay);
    this.timer.unref?.();
  }

  invalidateFonts() {
    this.fontGeneration++;
    this.matchReview = null;
    this.schedule(0);
  }

  async running() {
    try {
      if (process.platform === 'win32') {
        const { stdout } = await exec('tasklist.exe', ['/FI', 'IMAGENAME eq Affinity.exe', '/FO', 'CSV', '/NH'], { windowsHide: true });
        return /^"Affinity\.exe",/im.test(stdout);
      }
      await exec('pgrep', ['-f', '^/Applications/Affinity.app/Contents/MacOS/Affinity']);
      return true;
    } catch { return false; }
  }

  async tick() {
    if (this.busy || this.mutating || this.stopped) { this.schedule(500); return; }
    this.busy = true;
    let delay = 1000;
    try {
      if (!this.client) {
        this.listedGeneration = -1;
        this.setStatus(this.state.status === 'disconnected' ? 'detecting' : 'reconnecting');
        this.client = this.clientFactory({
          onClose: () => {
            if (this.stopped) return;
            this.client = null;
            this.setStatus('reconnecting', { error: '本机连接已断开' });
            this.schedule(2500);
          }
        });
        this.setStatus('starting-connector');
        await this.client.connect();
        this.setStatus('connecting');
        await this.client.callTool('read_sdk_documentation_topic', { filename: 'preamble' });
      }
      if (!this.client.ready) throw Error('Affinity 握手尚未完成');
      const changeNumber = this.changeNumber;
      const generation = this.fontGeneration;
      const value = await this.execute('status', { includeFonts: this.listedGeneration !== generation });
      if (this.mutating || this.changeNumber !== changeNumber) return;
      if (value.fonts && generation === this.fontGeneration) {
        this.affinityIDs = value.fonts.map(font => font.id);
        this.listedGeneration = generation;
      }
      this.setStatus('connected', {
        ...selectionState(value),
        affinityCount: this.affinityIDs.length
      });
    } catch (error) {
      delay = 3000;
      const message = String(error.message || error);
      if (this.client) { this.client.close(); this.client = null; }
      if (/PERMISSION_DENIED|permission|权限/i.test(message)) {
        this.setStatus('permission-denied', { error: message });
      } else if (/protocol|版本|Unsupported/i.test(message)) {
        this.setStatus('incompatible', { error: message });
      } else if (!await this.running()) {
        if (this.getSettings().affinityAutoLaunch !== false) {
          if (Date.now() - this.lastLaunch > 15000) {
            this.lastLaunch = Date.now();
            this.focus().catch(() => {});
          }
          this.setStatus('waiting-host', { error: '正在启动 Affinity 并等待本机服务' });
        } else {
          this.setStatus('host-not-running', { error: '启动 Affinity 后会自动连接' });
        }
      } else {
        this.setStatus(this.state.status === 'connected' ? 'reconnecting' : 'failed', { error: message });
      }
    } finally {
      this.busy = false;
      this.schedule(delay);
    }
  }

  async execute(action, payload = {}) {
    if (!this.client?.ready) throw Error(this.state.statusText || 'Affinity 未连接');
    const result = await this.client.callTool('execute_script', {
      script: affinityScript(this.hostSource, action, payload)
    });
    const text = toolText(result);
    const match = /(?:^|\r?\n)FONT_MANAGE_RESULT (.+?)(?=\r?\n|$)/.exec(text);
    if (!match) throw Error(text.trim() || 'Affinity 没有返回可识别的结果');
    const value = JSON.parse(match[1]);
    if (!value.ok) throw Error(value.error || 'Affinity 操作失败');
    return value;
  }

  async apply(font, signature) {
    if (this.mutating) throw Error('上一项应用正在完成');
    if (!this.state.connected) throw Error(`Affinity 尚未连接：${this.state.statusText}`);
    this.mutating = true;
    this.changeNumber++;
    try {
      const value = await this.execute('apply', { font, signature });
      if (!value.verified) throw Error(`Affinity 未能确认目标字款（当前 ${value.font || '混合字体'}）`);
      this.setStatus('connected', selectionState(value));
      return value;
    } finally {
      this.mutating = false;
      this.schedule(0);
    }
  }

  async outline(signature = this.state.signature) {
    if (this.mutating) throw Error('上一项操作正在完成');
    if (!this.state.connected) throw Error(`Affinity 尚未连接：${this.state.statusText}`);
    if (!this.state.canOutline) throw Error('请先在 Affinity 中选择可编辑文本对象。');
    this.mutating = true;
    this.changeNumber++;
    try {
      const value = await this.execute('outline', { signature });
      if (!value.outlined) throw Error('Affinity 未能完成转曲。');
      this.setStatus('connected', selectionState(value));
      return value;
    } finally {
      this.mutating = false;
      this.schedule(0);
    }
  }

  async restoreText({ signature = this.state.signature, hint, choice, reviewId } = {}) {
    if (this.mutating) throw Error('上一项操作正在完成');
    if (!this.state.connected) throw Error('Affinity 尚未连接');
    if (!this.state.canRestore || signature !== this.state.signature) throw Error('选区已变化，请重新选择文字曲线。');
    this.mutating = true;
    this.changeNumber++;
    try {
      let value;
      if (this.state.restoreMode === 'match') {
        let match;
        if (choice !== undefined) {
          if (this.matchReview?.signature !== signature || this.matchReview.id !== reviewId || !Number.isInteger(choice)) throw Error('字体候选已过期。');
          match = this.matchReview.candidates[choice];
          if (!match) throw Error('请重新选择匹配字款。');
        } else {
          const source = await this.execute('read-outlines', { signature });
          const request = { shapes: source.shapes, fonts: this.affinityIDs, hint: String(hint ?? source.hint ?? '').trim().slice(0, 256) };
          match = await this.recognizeOutline(request);
          if (hint === undefined && request.hint && !match.recognized && !match.fontAmbiguous && !match.textAmbiguous) {
            match = await this.recognizeOutline({ ...request, hint: '' });
          }
          const texts = [...new Set([
            ...(match.outlineVerified || match.recognized ? [match.text] : []),
            ...(match.proposedTexts?.length ? match.proposedTexts : [match.text])
          ].filter(Boolean))];
          const sources = source.sources.filter(item => texts.includes(item.text) && item.font && item.box.height > 0);
          const primaryText = texts[0];
          const ratio = box => box.width / box.height;
          const nearby = (a, b) => Math.abs((a.x+a.width/2)-(b.x+b.width/2)) <= Math.max(a.width,b.width)
            && Math.abs((a.y+a.height/2)-(b.y+b.height/2)) <= 2*Math.max(a.height,b.height);
          const unique = sources.length === 1 && sources[0].text === primaryText && nearby(sources[0].box, source.box) &&
            Math.abs(Math.log(ratio(sources[0].box) / ratio(source.box))) < 0.15;
          if (unique && (match.recognized ? match.font === sources[0].font && match.text === sources[0].text : (match.proposalSource === 'vision' && !match.candidates?.some(candidate =>
            candidate.outlineVerified && (candidate.font !== sources[0].font || candidate.text !== sources[0].text))))) {
            match = { source: sources[0] };
          } else if (!match.recognized) {
            const candidates = [
              ...sources.map(source => ({ text: source.text, font: source.font, source })),
              ...(match.candidates || []).filter(item => item.layoutVerified && item.outlineVerified)
            ];
            this.matchReview = { id: this.changeNumber, signature, candidates };
            return { review: true, reviewId: this.matchReview.id, signature, message: sources.length ? '工程中有同文原稿。请选择要恢复的文字层。' : match.message,
              text: primaryText || '', candidates: candidates.map(({ text, font, source }) => ({ text, font, source: !!source })) };
          }
        }
        if (match.source) {
          value = await this.execute('restore-source', { signature, source: match.source });
          if (!value.fontUnavailable && !this.affinityIDs.includes(match.source.font)) this.invalidateFonts();
        } else {
          value = await this.execute('replace-outlines', { signature, match: { text: match.text, font: match.font, size: match.size, origin: match.origin } });
        }
      } else {
        value = await this.execute('restore-text', { signature });
      }
      this.matchReview = null;
      if (!value.restored) throw Error('Affinity 未能还原文字。');
      this.setStatus('connected', selectionState(value));
      return value;
    } finally {
      this.mutating = false;
      this.schedule(0);
    }
  }

  async reconnect() {
    if (this.client) { this.client.close(); this.client = null; }
    this.setStatus('reconnecting');
    if (!await this.running()) await this.focus();
    this.schedule(0);
  }

  async focus() {
    if (process.platform !== 'win32') {
      await exec('/usr/bin/open', ['-b', 'com.canva.affinity']);
      return;
    }
    const script = [
      "$p = Get-Process -Name Affinity -ErrorAction SilentlyContinue | Where-Object MainWindowHandle | Select-Object -First 1",
      "if ($p) { (New-Object -ComObject WScript.Shell).AppActivate($p.Id) | Out-Null; exit 0 }",
      "$app = Get-StartApps | Where-Object Name -eq 'Affinity' | Select-Object -First 1",
      "if (!$app) { exit 1 }",
      "Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\\' + $app.AppID)"
    ].join('\n');
    try {
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    } catch {
      throw Error('请从 Windows 开始菜单打开 Affinity，并启用本机 MCP 后重试。');
    }
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.client) this.client.close();
    this.client = null;
  }
}

module.exports = { AffinityHost, labels };
