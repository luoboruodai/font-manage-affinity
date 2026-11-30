'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { AffinityHost } = require('../server/affinity-host.cjs');

const signature = 'doc/selection/17';
const bounds = { x: 40, y: 80, width: 200, height: 50 };
const original = { path: '2.0', text: 'Sample', font: 'Original-Medium', box: bounds };
const noMatch = { recognized: false, proposalSource: 'vision', proposedTexts: ['Sample'], candidates: [] };
function hostWith(sources, result) {
  const host = new AffinityHost({ root: path.resolve(__dirname, '..'), dataDir: '', recognizeOutline: async () => result });
  Object.assign(host.state, { status: 'connected', connected: true, canRestore: true, restoreMode: 'match', signature });
  const calls = [];
  host.schedule = () => {};
  host.execute = async (action, request) => {
    calls.push({ action, request });
    return action === 'read-outlines' ? { sources, shapes: [], box: bounds } :
      { restored: true, font: original.font, fontUnavailable: true, signature: 'updated' };
  };
  return { host, calls };
}
test('a unique nearby hidden original can restore an unavailable named face', async () => {
  const { host, calls } = hostWith([original], noMatch);
  const result = await host.restoreText({ signature });
  assert.equal(result.fontUnavailable, true);
  assert.deepEqual(calls.map(call => call.action), ['read-outlines','restore-source']);
  assert.deepEqual(calls[1].request, { signature, source: original });
});
test('competing original layers require the exact review the user saw', async () => {
  const { host, calls } = hostWith([original, { ...original, path: '3', font: 'Alternate' }], noMatch);
  const first = await host.restoreText({ signature });
  assert.equal(first.candidates.length, 2);
  const second = await host.restoreText({ signature });
  await assert.rejects(host.restoreText({ signature, reviewId: first.reviewId, choice: 1 }), /过期/);
  assert.equal(calls.filter(call => call.action === 'restore-source').length, 0);
  await host.restoreText({ signature, reviewId: second.reviewId, choice: 1 });
  assert.equal(calls.at(-1).request.source.font, 'Alternate');
});
test('OCR alone and candidates with a different layout cannot replace a selection', async () => {
  const { host, calls } = hostWith([], { ...noMatch, candidates: [{ ...original, outlineVerified: true, layoutVerified: false }] });
  const result = await host.restoreText({ signature });
  assert.ok(result.review);
  assert.deepEqual(result.candidates, []);
  await assert.rejects(host.restoreText({ signature:'other selection', choice:0 }), /选区已变化/);
  assert.equal(calls.length, 1);
});

test('an OCR typo on a hidden layer cannot replace contour-verified spelling', async () => {
  const { host, calls } = hostWith([{ ...original, text: 'fiudio' }], {
    recognized: true, outlineVerified: true, proposedTexts: ['fiudio'], text: 'Studio',
    font: original.font, size: 46, origin: { x: 30, y: 50 }
  });
  await host.restoreText({ signature });
  assert.deepEqual(calls.map(call => call.action), ['read-outlines', 'replace-outlines']);
  assert.equal(calls.at(-1).request.match.text, 'Studio');
});
