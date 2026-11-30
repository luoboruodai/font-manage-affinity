'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { AffinityHost } = require('../server/affinity-host.cjs');
const { nativeBinary } = require('../server/native-binary.cjs');

const root = path.join(__dirname, '..');
const fixtures = path.join(__dirname, 'fixtures');
const isWindows = process.platform === 'win32';
const hosted = process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const fontIDs = ['ArialMT', 'Georgia', 'CourierNewPS-BoldMT', 'MicrosoftYaHei'];
const near = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);

function powershell(file) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & '${path.join(fixtures, file).replaceAll("'", "''")}'`],
  { cwd: root, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, timeout: 90000 });
}
function recognize(requests) {
  const input = requests.map((request, seq) => JSON.stringify({ op: 'recognizeOutline', seq, ...request })).join('\n') + '\n';
  const lines = execFileSync(nativeBinary(root, 'font-engine'), [], { cwd: root, input, encoding: 'utf8', timeout: 180000 });
  const replies = lines.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(replies.length, requests.length);
  replies.forEach((reply, seq) => { assert.equal(reply.seq, seq); assert.equal(reply.error, undefined); });
  return replies;
}

test('Windows rebuilds three unlabelled lines and a Chinese line using real local glyphs', { skip: !isWindows }, () => {
  const samples = JSON.parse(powershell('windows-font-paths.ps1'));
  const requests = samples.map(sample => ({ shapes: sample.shapes, hint: '', fonts: fontIDs }));
  const altered = structuredClone(samples[0].shapes);
  for (const curve of altered.at(-1).curves) {
    curve.start[0] += 10;
    for (const segment of curve.segments) segment[0] += 10;
  }
  const replies = recognize([...requests,
    { ...requests.at(-1), hint: samples.at(-1).text },
    { ...requests[0], hint: 'Metro 59' },
    { ...requests[0], hint: samples[0].text, shapes: altered },
    { ...requests[0], fonts: ['FontManage-MissingFace'] },
    { shapes: [{ curves: [{ start: [0, 0], closed: false, segments: [[20, 10], [25, 0]] }] }], fonts: fontIDs },
    { ...requests.at(-1), hint: samples.at(-1).text, fonts: ['MicrosoftYaHei', 'MicrosoftYaHeiUI'] }]);
  for (const [i, result] of replies.entries()) {
    console.log(`Windows outline case ${i}: ${result.reason} ${result.text || ''} ${result.font || ''}`);
  }
  for (const [index, { text, size, origin }] of samples.entries()) {
    const result = replies[index];
    assert.equal(result.recognized, true, JSON.stringify(result));
    assert.equal(result.text, text);
    assert.equal(result.font, fontIDs[index]);
    assert.equal(result.outlineVerified, true);
    assert.equal(result.layoutVerified, true);
    near(result.size, size, 0.08);
    near(result.origin.x, origin.x, 0.1);
    near(result.origin.y, origin.y, 0.1);
    console.log(`Verified Windows match: ${result.text} | ${result.font} | ${result.size.toFixed(3)} pt`);
  }
  const withHint = replies[samples.length];
  assert.equal(withHint.recognized, true, JSON.stringify(withHint));
  assert.equal(withHint.text, samples.at(-1).text);
  assert.equal(withHint.font, fontIDs.at(-1));
  for (const result of replies.slice(samples.length + 1)) assert.equal(result.recognized, false, JSON.stringify(result));
  const ambiguous = replies.at(-1);
  assert.equal(ambiguous.reason, 'ambiguous-font', JSON.stringify(ambiguous));
  const matchedFaces = ambiguous.candidates.filter(face => face.layoutVerified && face.outlineVerified).map(face => face.font);
  assert.deepEqual(new Set(matchedFaces), new Set(['MicrosoftYaHei', 'MicrosoftYaHeiUI']));
});

test('Windows Reverse accepts unnamed Affinity curves and passes the reconstructed layer to the host', {
  skip: !isWindows || !hosted,
}, async t => {
  powershell('ci-abel-font.ps1');
  const {shapes} = JSON.parse(fs.readFileSync(path.join(fixtures, 'affinity-abel-orbit.json'), 'utf8'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'font-manage-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const host = new AffinityHost({ root, dataDir: dir, recognizeOutline: request => recognize([request])[0] });
  host.client = { ready: true };
  host.schedule = () => {};
  const { fonts } = JSON.parse(execFileSync(nativeBinary(root, 'font-engine'), [], {
    cwd: root, input: '{"op":"fonts"}\n', encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60000
  }));
  assert.ok(fonts.some(face => face.id === 'Abel-Regular'), 'Test font missing from WPF catalog');
  const signature = 'qa/document/curves';
  const calls = [];
  host.execute = async (action, payload) => {
    calls.push(action);
    switch (action) {
      case 'status': return { canRestore: true, restoreMode: 'match', signature, fonts };
      case 'read-outlines': return { shapes, sources: [], hint: '' };
      case 'replace-outlines': {
        assert.equal(payload.signature, signature);
        assert.equal(payload.match.text, 'Orbit 72');
        assert.equal(payload.match.font, 'Abel-Regular');
        near(payload.match.size, 46.5, 0.08);
        near(payload.match.origin.x, 143.25, 0.1);
        near(payload.match.origin.y, 184.5, 0.1);
        console.log('Affinity contour result on Windows ' + JSON.stringify(payload.match));
        return { restored: true };
      }
      default: assert.fail(action);
    }
  };
  await host.tick();
  assert.equal(host.state.canRestore, true);
  const result = await host.restoreText({ signature });
  assert.equal(result.restored, true, JSON.stringify(result));
  assert.deepEqual(calls, ['status', 'read-outlines', 'replace-outlines']);
});
