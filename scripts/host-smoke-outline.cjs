'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { AffinityMCP, toolText } = require('../server/affinity-mcp.cjs');
const { affinityScript } = require('../server/affinity-script.cjs');

const root = path.resolve(__dirname, '..');
const hostSource = fs.readFileSync(path.join(root, 'src', 'host.js'), 'utf8');
const evidence = path.join(root, 'private', 'validation', 'v06');
fs.mkdirSync(evidence, { recursive: true });
const watchdog = setTimeout(() => { console.error('转曲 QA 超时'); process.exit(2); }, 90000);

(async () => {
  const client = new AffinityMCP({ requestTimeout: 15000 });
  const checks = [];
  let qaDocumentId = '', qaClosed = false;
  function check(value, label, detail) {
    if (!value) throw Error(label + (detail ? `：${JSON.stringify(detail)}` : ''));
    checks.push({ label, result: 'PASS', detail });
  }
  async function run(action, payload = {}) {
    const response = await client.callTool('execute_script', { script: affinityScript(hostSource, action, payload) });
    const text = toolText(response), match = /FONT_MANAGE_RESULT (.+?)(?=\r?\n|$)/.exec(text);
    if (!match) throw Error(text || '没有宿主结果');
    return JSON.parse(match[1]);
  }
  async function closeQA() {
    if (!qaDocumentId || qaClosed) return;
    const closeScript = `const {Document}=require('/document.js');try{const doc=Document.current;if(!doc||String(doc.sessionUuid)!==${JSON.stringify(qaDocumentId)})throw new Error('current document is not the QA document');const texts=doc.currentSpread.children.all.toArray().filter(node=>node.isTextNode).map(node=>node.storyInterface.story.text);if(!texts.includes('Font Manage · 字体对照'))throw new Error('QA marker missing');const id=String(doc.sessionUuid);doc.close();console.log('QA_CLOSE_RESULT '+JSON.stringify({ok:true,closed:id}));}catch(error){console.log('QA_CLOSE_RESULT '+JSON.stringify({ok:false,error:String(error.message||error)}));}`;
    const response = await client.callTool('execute_script', { script: closeScript });
    const match = /QA_CLOSE_RESULT (.+?)(?=\r?\n|$)/.exec(toolText(response));
    const result = match ? JSON.parse(match[1]) : { ok: false, error: toolText(response) };
    if (!result.ok) throw Error(result.error || 'QA 文档关闭失败');
    qaClosed = true;
  }
  try {
    await client.connect();
    await client.callTool('read_sdk_documentation_topic', { filename: 'preamble' });
    const created = await run('qa-create');
    qaDocumentId = created.documentId;
    check(created.ok && created.created && created.count === 1, '创建独立 QA 文本对象', created);
    const outlined = await run('outline');
    check(outlined.ok && outlined.outlined && outlined.outlineCount === 1, '文本对象一键转曲', outlined);
    check(outlined.canRestore && outlined.restoreCount > 0, '转曲结果带有可还原元数据', outlined);
    const state = await run('qa-outline-state');
    check(state.markCount > 0 && state.marks[0].description.includes('"version":2'), '元数据随转曲结果保存', state);
    const restored = await run('restore-text');
    check(restored.ok && restored.restored && restored.restoredCount === 1, '转曲结果逆向回文本层', restored);
    const inspected = await run('qa-inspect');
    check(inspected.text === 'ABCD' && inspected.size === 40 && inspected.fonts.every(font => font === 'ArialMT'), '还原后文字、字号和字体一致', inspected);
    const lock = JSON.parse(fs.readFileSync(path.join(process.env.HOME, 'Library/Application Support/Font Manage/workspace.lock'), 'utf8'));
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 520, height: 780 } });
      await page.goto(lock.url);
      await page.waitForFunction(() => !!window.__fontManage);
      async function checkSelected(prefix, screenshot) {
        await page.waitForFunction(() => window.__fontManage.selection.includes('ArialMT'), undefined, { timeout: 5000 });
        const selection = await page.evaluate(() => window.__fontManage.selection);
        check(selection.includes('ArialMT'), `${prefix}：自动定位精确字款`, selection);
        const selectedRow = page.locator('.font-row[aria-selected="true"]');
        await selectedRow.waitFor({ state: 'visible', timeout: 5000 });
        check(await selectedRow.getAttribute('data-font') === 'ArialMT', `${prefix}：高亮行与当前字款一致`, await selectedRow.getAttribute('data-font'));
        await page.waitForFunction(() => document.querySelector('.font-row[aria-selected="true"] img')?.src.startsWith('data:image/png'), undefined, { timeout: 10000 });
        await selectedRow.locator('img').evaluate(async image => { await image.decode(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        const geometry = await selectedRow.evaluate(row => {
          const item = row.getBoundingClientRect(), list = document.querySelector('#font-list'), viewport = list.getBoundingClientRect();
          return { top: item.top, bottom: item.bottom, viewportTop: viewport.top, viewportBottom: viewport.bottom, scrollTop: list.scrollTop, transform: row.style.transform, index: row.getAttribute('aria-posinset') };
        });
        check(geometry.top >= geometry.viewportTop && geometry.bottom <= geometry.viewportBottom, `${prefix}：高亮字款实际进入视口`, geometry);
        await page.screenshot({ path: path.join(evidence, screenshot) });
      }
      await checkSelected('重开面板', 'restored-font-selected-520x780.png');
      const otherRow = page.locator('.font-row').nth(1), otherID = await otherRow.getAttribute('data-font');
      await otherRow.click();
      const otherSelection = await page.evaluate(() => window.__fontManage.selection);
      check(otherID !== 'ArialMT' && otherSelection.length === 1 && otherSelection[0] === otherID, '测试前面板已选择其他字款', otherSelection);
      await page.locator('#outline-text').click();
      await page.waitForFunction(() => !document.querySelector('#restore-text').disabled, undefined, { timeout: 5000 });
      await page.locator('#restore-text').click();
      await checkSelected('同面板按钮还原', 'restored-font-selected-inline-520x780.png');
    } finally { await browser.close(); }
    const reinspected = await run('qa-inspect');
    check(reinspected.text === 'ABCD' && reinspected.size === 40 && reinspected.fonts.every(font => font === 'ArialMT'), '面板按钮再次还原后的宿主结果一致', reinspected);
    await closeQA();
    check(qaClosed, 'QA 文档关闭且不保存', null);
    fs.writeFileSync(path.join(evidence, 'outline-results.json'), JSON.stringify({ checks, created, outlined, state, restored, inspected }, null, 2));
    for (const item of checks) console.log(`${item.result} ${item.label}`);
  } finally {
    try { await closeQA(); } catch (error) { console.error(error.stack); process.exitCode = 1; }
    client.close(); clearTimeout(watchdog);
  }
})().catch(error => { console.error(error.stack); clearTimeout(watchdog); process.exitCode = 1; });
