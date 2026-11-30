'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const root = path.join(__dirname, '..');
const skip = process.platform !== 'darwin';
let scratch, engine, fixture;
before(() => {
  if (skip) return;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'font-outline-'));
  engine = path.join(scratch, 'engine'); fixture = path.join(scratch, 'fixture');
  for (const [source, target] of [['native/FontEngine.swift', engine], ['tests/fixtures/outline-font-paths.swift', fixture]]) {
    execFileSync('swiftc', ['-O', '-framework', 'AppKit', '-framework', 'CoreText', path.join(root, source), '-o', target]);
  }
});
after(() => { if (scratch) fs.rmSync(scratch, { recursive: true, force: true }); });
function outline(font = 'ArialMT', text = 'SIGMA', size = 72, tracking = 0, layout = 'default') {
  return JSON.parse(execFileSync(fixture, [font, text, String(size), String(tracking), layout], { encoding: 'utf8' }));
}
function recognize(payload) {
  return JSON.parse(execFileSync(engine, [], { cwd: root, input: JSON.stringify({ op: 'recognizeOutline', payload, seq: 47 }) + '\n', encoding: 'utf8', timeout: 90000 }));
}
test('verifies SIGMA against different installed font outlines at translated document coordinates', { skip }, () => {
  for (const [font, size] of [['ArialMT', 72], ['TimesNewRomanPSMT', 37.5], ['CourierNewPS-BoldMT', 112]]) {
    const result = recognize({ ...outline(font, 'SIGMA', size), fonts: ['ArialMT', 'TimesNewRomanPSMT', 'CourierNewPS-BoldMT'] });
    assert.equal(result.recognized, true, JSON.stringify(result));
    assert.equal(result.font, font); assert.equal(result.text, 'SIGMA'); assert.deepEqual(result.proposedTexts, ['SIGMA']);
    assert.ok(Math.abs(result.size - size) < 0.01);
    assert.ok(Math.abs(result.origin.x - 83.25) < 0.01);
    assert.ok(Math.abs(result.origin.y - 219.5) < 0.01);
    assert.equal(result.layoutVerified, true); assert.equal(result.outlineVerified, true);
    assert.equal(result.seq, 47);
  }
});
test('supports arbitrary text and detached dots without an example-specific alphabet', { skip }, () => {
  const result = recognize({ ...outline('ArialMT', 'Hello ij 907'), fonts: ['ArialMT'] });
  assert.equal(result.recognized, true, JSON.stringify(result));
});
test('local OCR proposes text then genuine outlines verify it', { skip }, () => {
  const result = recognize({ ...outline(), hint: '', fonts: ['ArialMT'] });
  assert.equal(result.text, 'SIGMA', JSON.stringify(result)); assert.equal(result.recognized, true);
  assert.equal(result.proposalSource, 'vision');
});
test('wrong hints cannot pass genuine outline verification', { skip }, () => {
  const result = recognize({ ...outline(), hint: 'S1GMA', fonts: ['ArialMT'] });
  assert.equal(result.recognized, false); assert.equal(result.reason, 'outline-mismatch');
});
test('custom tracking identifies glyphs but declines automatic line restoration', { skip }, () => {
  const result = recognize({ ...outline('ArialMT', 'SIGMA', 72, 18), fonts: ['ArialMT'] });
  assert.equal(result.text, 'SIGMA', JSON.stringify(result));
  assert.equal(result.verification, 'glyphs'); assert.equal(result.layoutVerified, false);
  assert.equal(result.recognized, false);
});
test('nonletter drawing and malformed/open paths are rejected', { skip }, () => {
  const rectangle = { start: [10, 10], segments: [[130, 10], [130, 80], [10, 80]] };
  for (const curves of [[rectangle], [{ ...rectangle, closed: false }], [{ start: [0, 0], segments: [[1, 2, 3]] }]]) {
    const result = recognize({ shapes: [{ curves }], hint: 'SIGMA', fonts: ['ArialMT'] });
    assert.equal(result.recognized, false);
  }
});
test('near-identical installed glyph outlines are surfaced as font ambiguity', { skip }, () => {
  const result = recognize({ ...outline('ArialMT', 'I'), fonts: ['ArialMT', 'HelveticaNeue'] });
  assert.ok(result.distance < 0.025);
  assert.equal(result.fontAmbiguous, true, JSON.stringify(result));
  assert.equal(result.recognized, false); assert.equal(result.reason, 'ambiguous-font');
  assert.ok(result.candidates.every(candidate => candidate.origin && candidate.layoutVerified && typeof candidate.outlineVerified === 'boolean'));
});
test('Avenir curves with cubic line segments recover their spelling, point size and baseline', { skip }, () => {
  const payload = outline('AvenirNext-DemiBold', 'SIGMA', 45, 0, 'no-kerning');
  for (const shape of payload.shapes) {
    for (const contour of shape.curves) {
      let previous = contour.start;
      contour.segments = contour.segments.map(segment => {
        const cubic = segment.length === 2 ? [...previous, ...segment, ...segment] : segment;
        previous = segment.slice(-2);
        return cubic;
      });
    }
  }
  const result = recognize({ ...payload, hint: '', fonts: ['AvenirNext-DemiBold'] });
  assert.equal(result.recognized, true, JSON.stringify(result));
  assert.equal(result.text, 'SIGMA'); assert.equal(result.font, 'AvenirNext-DemiBold');
  assert.ok(Math.abs(result.size - 45) < 0.01);
  assert.ok(Math.abs(result.origin.x - 83.25) < 0.01);
  assert.ok(Math.abs(result.origin.y - 219.5) < 0.01);
});
test('one incorrect character cannot hide in the ink area of a long line', { skip }, () => {
  const text = 'SIGMA'.repeat(8);
  const result = recognize({ ...outline('ArialMT', text), hint: text.slice(0, 19) + 'H' + text.slice(20), fonts: ['ArialMT'] });
  assert.equal(result.recognized, false, JSON.stringify(result));
});
test('an unavailable PostScript id cannot silently match through CoreText fallback', { skip }, () => {
  const result = recognize({ ...outline(), fonts: ['Font-Manage-Missing-Outline-Test'] });
  assert.equal(result.recognized, false); assert.equal(result.reason, 'font-unavailable');
  assert.deepEqual(result.unavailableFonts, ['Font-Manage-Missing-Outline-Test']);
});

test('joins same-line OCR fragments and checks their original word spacing', { skip }, () => {
  const font = 'CourierNewPS-BoldMT', text = 'Code 907';
  const result = recognize({ ...outline(font, text, 42), hint: '', fonts: [font] });
  assert.equal(result.recognized, true, JSON.stringify(result));
  assert.equal(result.text, text);
  assert.equal(result.verification, 'line');
});
test('verifies unkerned Affinity-style advances against the full line', { skip }, () => {
  const font = 'AvenirNext-DemiBold', text = 'North';
  const result = recognize({ ...outline(font, text, 55, 0, 'no-kerning'), fonts: [font] });
  assert.equal(result.recognized, true, JSON.stringify(result));
  assert.ok(Math.abs(result.size - 55) < 0.01);
});
test('an all-caps face requires spelling confirmation for identical case outlines', { skip }, t => {
  const font = 'DoctorGlitch', shape = outline(font, 'Vector', 42);
  const first = recognize({ ...shape, fonts: [font], hint: '' });
  if (first.reason === 'font-unavailable') return t.skip('DoctorGlitch is unavailable');
  assert.equal(first.recognized, false);
  assert.equal(first.reason, 'ambiguous-text');
  const choices = first.candidates.map(c => c.text);
  assert.ok(choices.includes('VECTOR') && choices.includes('Vector'));
  assert.equal(recognize({ ...shape, fonts: [font] }).text, 'Vector');
});
