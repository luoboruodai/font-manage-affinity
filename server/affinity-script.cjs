'use strict';

const { outlineTools } = require('./outline-selection.cjs');

function affinityScript(hostSource, action, payload = {}) {
  return `
const Host = (() => { const module = { exports: {} };
${hostSource}
return module.exports; })();
const { Document } = require('/document.js');
const { Selection, TextSelection } = require('/selections.js');
const { StoryBuilder } = require('/storybuilder.js');
const { StoryDelta } = require('/storydelta.js');
const { GlyphAttDoubleType } = require('/glyphatts.js');
const { ArtTextNodeDefinition, FrameTextNodeDefinition } = require('/nodes.js');
const { AddChildNodesCommandBuilder, DocumentCommand } = require('/commands.js');
const outlines = (${outlineTools.toString()})();
const OUTLINE_TAG_KEY = 'fontManage.outline';
const action = ${JSON.stringify(action)};
const request = ${JSON.stringify(payload)};
function nodePath(node, doc) {
  const parts = [];
  let current = node;
  while (current && !current.isSameNode(doc.currentSpread)) {
    const parent = current.parent;
    if (!parent) return 'unrooted';
    const siblings = parent.children.toArray();
    const index = siblings.findIndex(item => item.isSameNode(current));
    if (index < 0) return 'detached';
    parts.unshift(index);
    current = parent;
  }
  return parts.join('.');
}
function outlineTag(node) {
  try { return node.hasKey(OUTLINE_TAG_KEY) ? node.getValueForKey(OUTLINE_TAG_KEY) : ''; } catch { return ''; }
}
function outlineMarks(doc) {
  return (doc?.selection.items.toArray() || []).filter(item => outlineTag(item.node));
}
function requireCurrent(c) {
  if (request.signature !== c.signature) throw Error('Affinity 选区已变化，请再次点击当前选区的操作。');
}
function boxOf(node) {
  const { x, y, width, height } = node.getSpreadBaseBox(false);
  return { x, y, width, height };
}
function inkBox(leaves) {
  const boxes = leaves.map(boxOf);
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, width: Math.max(...boxes.map(b => b.x + b.width)) - x,
    height: Math.max(...boxes.map(b => b.y + b.height)) - y };
}
function sourceLayers(doc, roots) {
  const found = [];
  function visit(node, hidden) {
    if (roots.some(root => root.isSameNode(node))) return;
    hidden = hidden || node.isVisible === false;
    if (node.isArtTextNode && hidden) {
      const story = node.storyInterface.story;
      if (story.text.length && story.text.length <= 256 && !story.text.includes('\\n')) {
        found.push({ path: nodePath(node, doc), text: story.text, font: story.getGlyphAtts(0).font.postscriptName,
          box: boxOf(node), node });
      }
    } else if (node.isGroupNode || node.isContainerNode || node.isArtboardEnabled) {
      node.children.toArray().forEach(child => visit(child, hidden));
    }
  }
  doc.currentSpread.children.toArray().forEach(node => visit(node, false));
  return found;
}
function insertText(doc, anchor, source, fill) {
  const { InsertionMode } = require('/commands.js');
  const story = StoryBuilder.create();
  if (source.kind === 'art') story.setToArtisticTextDefaultStyle(doc.dpi, doc.rasterFormat);
  else story.setToFrameTextDefaultStyle(doc.dpi, doc.rasterFormat);
  if (fill) story.applyGlyphDelta(StoryDelta.createBrushFill(fill));
  for (const run of source.runs || [source]) {
    story.applyGlyphDelta(StoryDelta.createGlyphDouble(GlyphAttDoubleType.Height, run.size));
    if (run.font) story.applyGlyphDelta(StoryDelta.createPostscriptName(run.font));
    story.addText(run.text);
  }
  const definition = source.kind === 'art'
    ? ArtTextNodeDefinition.createFromStoryBuilder(source.origin || { x: source.box.x, y: source.box.y }, story)
    : FrameTextNodeDefinition.createFromStoryBuilder(source.box, story);
  definition.userDescription = anchor.userDescription || source.text.slice(0, 80);
  const builder = AddChildNodesCommandBuilder.create();
  builder.forcePixelAlignment = false;
  builder.setInsertionTarget(anchor);
  builder.setInsertionMode(InsertionMode.Behind);
  builder.addNode(definition);
  const command = builder.createCommand(true);
  doc.executeCommand(command, false);
  const created = doc.selection.items.toArray()[0]?.node;
  if (!created?.isTextNode || !created.parent.isSameNode(anchor.parent)) throw Error('无法在原图层位置建立文字。');
  if (created.storyInterface.story.text !== source.text) throw Error('宿主回读的文字与目标不一致。');
  return created;
}
function withRollback(doc, selection, work) {
  const start = doc.history.position;
  try { return work(); } catch (error) {
    while (doc.history.position > start) {
      const before = doc.history.position;
      doc.undo();
      if (doc.history.position >= before) throw Error('Affinity 未能撤回此次操作，请检查文档历史记录。');
    }
    doc.selection = selection;
    throw error;
  }
}
function align(node, doc, targetBox) {
  const box = boxOf(node);
  const { Transform } = require('/geometry.js');
  const dx = targetBox.x - box.x, dy = targetBox.y - box.y;
  if (Math.abs(dx) + Math.abs(dy) > 0.00001) doc.applyTransform(Transform.createTranslate(dx, dy), node.selfSelection, {}, false);
}
function capture() {
  const doc = Document.current;
  const target = Host.captureTarget();
  const items = target ? target.selection.items.toArray() : [];
  const selected = doc?.selection.items.toArray().map(item => item.node) || [];
  const recovery = outlines.describe(selected, outlineTag);
  const paths = selected.map(node => nodePath(node, doc));
  const ranges = items.map(item => item.subSelections.map(sub => sub.ranges || []));
  const targetFonts = items.map(item => item.node.storyInterface.story.getGlyphAtts(
    item.subSelections.find(sub => sub.ranges?.length)?.ranges[0].begin || 0
  ).font.postscriptName);
  const font = targetFonts.length && targetFonts.every(value => value === targetFonts[0]) ? targetFonts[0] : '';
  const editable = items.length > 0 && items.every(item =>
    item.node.isEditable !== false && item.node.isLocalEditable !== false && item.node.isLocked !== true);
  return {
    target, document: doc?.name || doc?.title || '', documentId: String(doc?.sessionUuid || ''),
    count: items.length, font, editable, paths, ranges,
    canOutline: items.length > 0 && editable && items.length === selected.length,
    canRestore: !!recovery.mode, restoreCount: recovery.count || 0, restoreMode: recovery.mode,
    selectionReason: recovery.reason || '', selectionName: selected.length === 1 ? selected[0].userDescription || (selected[0].isTextNode ? selected[0].storyInterface.story.text.slice(0, 80) : '') : '',
    selectedCount: selected.length, selected, recovery,
    signature: JSON.stringify({ documentId: String(doc?.sessionUuid || ''), paths, ranges, mode: recovery.mode, revision: doc?.history?.position })
  };
}
function reply(c, extra = {}) {
  const value = {
    ok: true, document: c.document, documentId: c.documentId, count: c.count,
    font: c.font, editable: c.editable, signature: c.signature,
    canOutline: c.canOutline, canRestore: c.canRestore, restoreCount: c.restoreCount, restoreMode: c.restoreMode, selectionReason: c.selectionReason,
    selectionName: c.selectionName, selectedCount: c.selectedCount, ...extra
  };
  console.log('FONT_MANAGE_RESULT ' + JSON.stringify(value));
}
function fail(error) {
  console.log('FONT_MANAGE_RESULT ' + JSON.stringify({ ok: false, error: String(error.message || error) }));
}
try {
  let c = capture();
  if (action === 'status') {
    const fonts = request.includeFonts ? Host.enumerateFonts().map(({ native, ...font }) => font) : undefined;
    reply(c, { fonts });
  } else if (action === 'apply') {
    if (!c.target) throw new Error('请在 Affinity 中选择可编辑文本对象。');
    if (!c.editable) throw new Error('当前文本对象已锁定或不可编辑。');
    if (request.signature !== c.signature) throw new Error('Affinity 选区已变化，请确认当前对象后再应用。');
    if (!Host.enumerateFonts().some(font => font.id === request.font)) throw new Error('Affinity 中没有这款字体。');
    const before = c.font;
    Host.changeFont(c.target, { id: request.font }, false);
    c = capture();
    reply(c, { applied: true, verified: c.font === request.font, before, requested: request.font });
  } else if (action === 'outline') {
    if (!c.target) throw new Error('请在 Affinity 中选择可编辑文本对象。');
    if (!c.editable) throw new Error('当前文本对象已锁定或不可编辑。');
    const doc = c.target.doc;
    const items = c.target.selection.items.toArray();
    if (request.signature !== undefined) requireCurrent(c);
    if (!c.canOutline) throw Error('请仅选中可编辑文字。');
    const converted = withRollback(doc, doc.selection, () => {
      const all = [];
      for (const { node } of items) {
        const story = node.storyInterface.story, text = story.text;
        const runs = [];
        const chars = Array.from(text);
        for (let i = 0; i < chars.length; i++) {
          const atts = story.getGlyphAtts(i), last = runs[runs.length - 1];
          const font = atts.font.postscriptName, size = atts.height;
          if (last && last.font === font && last.size === size) last.text += chars[i];
          else runs.push({ font, size, text: chars[i] });
        }
        const source = { text, runs, kind: node.isArtTextNode ? 'art' : 'frame', box: boxOf(node) };
        const working = node.duplicate();
        if (!working?.isTextNode) throw Error('无法建立可还原的文字副本。');
        doc.convertToCurves(working.selfSelection, false);
        const converted = doc.selection.items.toArray().map(item => item.node);
        if (converted.length !== 1) throw Error('无法将转曲结果与原文字层一一对应。');
        source.ink = boxOf(converted[0]);
        // Keep the native story inside its curves, so mixed styling, frame flow and transforms travel with the outline.
        const { NodeMoveType } = require('/commands.js'), { NodeChildType } = require('/nodes.js');
        doc.setVisible(false, node.selfSelection, false);
        doc.executeCommand(DocumentCommand.createMoveNodes(node.selfSelection, converted[0], NodeMoveType.Inside, NodeChildType.Main), false);
        if (!node.parent.isSameNode(converted[0])) throw Error('未能随曲线保存原文字层。');
        const data = JSON.stringify({ version: 2, embeddedOriginal: true, items: [source] });
        doc.executeCommand(DocumentCommand.createSetTagValueForKey(converted[0].selfSelection, OUTLINE_TAG_KEY, data), false);
        all.push(converted[0]);
      }
      doc.selection = Selection.create(doc, all);
      return all;
    });
    reply(capture(), { outlined: true, outlineCount: items.length, markedCount: converted.length });
  } else if (action === 'read-outlines') {
    requireCurrent(c);
    if (c.restoreMode !== 'match') throw Error(c.selectionReason || '请选择需要逆向的文字曲线。');
    const sources = sourceLayers(Document.current, c.selected).map(({ node, ...metadata }) => metadata);
    reply(c, { shapes: outlines.geometry(c.recovery.leaves), hint: c.selectionName, sources, box: inkBox(c.recovery.leaves) });
  } else if (action === 'restore-source') {
    requireCurrent(c);
    if (c.restoreMode !== 'match') throw Error('请选择要还原的文字曲线。');
    const doc = Document.current, spec = request.source;
    const source = sourceLayers(doc, c.selected).find(item => item.path === spec.path && item.text === spec.text && item.font === spec.font);
    if (!source) throw Error('工程中的文字原稿已变化。');
    const target = inkBox(c.recovery.leaves);
    const { NodeMoveType } = require('/commands.js');
    const { NodeChildType } = require('/nodes.js');
    const { TransformBuilder } = require('/geometry.js');
    withRollback(doc, doc.selection, () => {
      const copy = source.node.duplicate();
      if (!copy?.isArtTextNode) throw Error('无法复制工程中的文字原稿。');
      doc.executeCommand(DocumentCommand.createMoveNodes(copy.selfSelection, c.selected[0], NodeMoveType.Before, NodeChildType.Main), false);
      doc.setVisible(true, copy.selfSelection, false);
      const box = boxOf(copy);
      if (!box.width || !box.height) throw Error('原稿没有可用的文字边界。');
      const fit = new TransformBuilder().translateXY(-box.x, -box.y)
        .scaleXY(target.width / box.width, target.height / box.height).translateXY(target.x, target.y).transform;
      doc.applyTransform(fit, copy.selfSelection, {}, false);
      const actual = boxOf(copy);
      if (!copy.parent.isSameNode(c.selected[0].parent) || copy.storyInterface.story.text !== source.text ||
          copy.storyInterface.story.getGlyphAtts(0).font.postscriptName !== source.font ||
          ['x', 'y', 'width', 'height'].some(key => Math.abs(actual[key] - target[key]) > Math.max(0.15, target.height * 0.002))) {
        throw Error('原稿未能对齐选区，原曲线已保留。');
      }
      doc.setVisible(false, Selection.create(doc, c.selected), false);
      doc.selection = copy.selfSelection;
    });
    const fontUnavailable = !Host.enumerateFonts().some(face => face.id === source.font);
    reply(capture(), { restored: true, restoredCount: 1, sourceRestored: true, text: source.text, fontUnavailable });
  } else if (action === 'replace-outlines') {
    requireCurrent(c);
    if (c.restoreMode !== 'match') throw Error('当前曲线选区已变化。');
    const doc = Document.current;
    const fill = outlines.solidFill(c.selected, c.recovery.leaves);
    const match = request.match;
    if (!match?.text || !match.font || !(match.size > 0) || !match.origin) throw Error('字体匹配结果不完整。');
    const source = { ...match, kind: 'art' };
    withRollback(doc, doc.selection, () => {
      const created = insertText(doc, c.selected[0], source, fill);
      const glyph = created.storyInterface.story.getGlyphAtts(0);
      if (glyph.font.postscriptName !== source.font) throw Error('Affinity 缺少匹配字款。');
      const { x, y, width, height } = inkBox(c.recovery.leaves);
      const actual = boxOf(created);
      if (Math.abs(actual.width - width) > Math.max(0.25, width * 0.012) ||
          Math.abs(actual.height - height) > Math.max(0.25, height * 0.012)) throw Error('匹配字体的实际排版与曲线不符，原曲线已保留。');
      align(created, doc, { x, y });
      const original = Selection.create(doc, c.selected);
      if (c.recovery.hiddenChildren) doc.setVisible(false, original, false);
      else doc.deleteSelection(original, false);
      doc.selection = created.selfSelection;
    });
    reply(capture(), { restored: true, restoredCount: 1, matched: true, text: match.text });
  } else if (action === 'restore-text') {
    const doc = Document.current;
    if (request.signature !== undefined) requireCurrent(c);
    if (!doc || c.restoreMode !== 'recorded') throw Error('请选择带转曲记录的文字轮廓。');
    const originals = c.selected;
    const plans = originals.map(node => {
      const data = JSON.parse(outlineTag(node));
      let source = data.items?.[0];
      if (data.items?.length > 1) {
        // Legacy multi-layer tags contain all sources. Attribute only an unambiguous layer.
        const box = boxOf(node);
        const matches = data.items.filter(s => Math.abs(s.box.x - box.x) < 0.5 && Math.abs(s.box.width - box.width) < 0.5);
        if (matches.length !== 1) throw Error('旧版记录包含多个原文字层，无法确定当前轮廓对应哪一层。');
        source = matches[0];
      }
      if (!source?.text) throw Error('转曲记录中缺少原文。');
      const embedded = data.embeddedOriginal && node.children.toArray().find(child => child.isTextNode &&
        child.isVisible === false && child.storyInterface.story.text === source.text);
      return { node, source, embedded };
    });
    withRollback(doc, doc.selection, () => {
      const created = plans.map(({ node, source, embedded }) => {
        if (embedded) {
          const { NodeMoveType } = require('/commands.js'), { NodeChildType } = require('/nodes.js');
          doc.executeCommand(DocumentCommand.createMoveNodes(embedded.selfSelection, node, NodeMoveType.Before, NodeChildType.Main), false);
          doc.setVisible(true, embedded.selfSelection, false);
          if (!embedded.parent.isSameNode(node.parent) || !embedded.isVisible) throw Error('无法取回原文字层。');
          return embedded;
        }
        const text = insertText(doc, node, source);
        const current = boxOf(node);
        if (source.ink) {
          align(text, doc, { x: source.box.x + current.x - source.ink.x, y: source.box.y + current.y - source.ink.y });
        } else align(text, doc, source.box);
        return text;
      });
      doc.deleteSelection(Selection.create(doc, originals), false);
      doc.selection = Selection.create(doc, created);
    });
    reply(capture(), { restored: true, restoredCount: plans.length });
  } else if (action === 'qa-outline-state') {
    const doc = Document.current;
    const marks = outlineMarks(doc).map(item => ({ path: nodePath(item.node, doc), description: outlineTag(item.node).slice(0, 120) }));
    reply(capture(), { marks, markCount: marks.length });
  } else if (action === 'qa-undo') {
    if (!c.target) throw new Error('没有可撤销的测试目标。');
    c.target.doc.undo();
    reply(capture(), { undone: true });
  } else if (action === 'qa-deselect') {
    if (Document.current) Document.current.selection = null;
    reply(capture());
  } else if (action === 'qa-select-all') {
    if (!c.target) throw new Error('没有测试文本对象。');
    const item = c.target.selection.items.toArray()[0];
    c.target.doc.selection = Selection.create(c.target.doc, item.node);
    reply(capture());
  } else if (action === 'qa-range') {
    if (!c.target) throw new Error('没有测试文本对象。');
    const item = c.target.selection.items.toArray()[0];
    const selection = Selection.create(c.target.doc, item.node);
    selection.addSubSelectionForNode(item.node, TextSelection.create([{ begin: 1, end: 3 }]));
    c.target.doc.selection = selection;
    reply(capture());
  } else if (action === 'qa-create') {
    const doc = Host.makeSpecimen([{ id: 'ArialMT', family: 'Arial', style: 'Regular' }], 'ABCD', 40);
    const nodes = doc.currentSpread.children.all.toArray();
    const node = nodes.find(item => item.isTextNode && item.storyInterface.story.text === 'ABCD');
    if (!node) throw new Error('没有创建测试文本。');
    doc.selection = Selection.create(doc, node);
    reply(capture(), { created: true });
  } else if (action === 'qa-inspect') {
    if (!c.target) throw new Error('没有测试文本对象。');
    const story = c.target.selection.items.toArray()[0].node.storyInterface.story;
    reply(c, { text: story.text, size: story.getGlyphAtts(0).height,
      fonts: [0, 1, 3].map(index => story.getGlyphAtts(index).font.postscriptName) });
  } else if (action === 'permissions') {
    const { Application } = require('/application.js');
    const fs = require('/fs.js');
    let filesystem = 'enabled', network = 'enabled';
    try { fs.exists(Application.userDesktopPath); } catch (error) { filesystem = String(error.message || error); }
    try {
      const { HttpRequest, RequestMethod } = require('/network.js');
      const probe = HttpRequest.create('http://127.0.0.1:1/', RequestMethod.Get);
      probe.setTimeoutInSec(1);
      probe.do();
    } catch (error) { network = String(error.message || error); }
    reply(c, { allowCodeGenerationFromStrings: Application.settings.allowCodeGenerationFromStrings, filesystem, network });
  } else {
    throw new Error('未知 Font Manage 宿主操作');
  }
} catch (error) { fail(error); }
`;
}

module.exports = { affinityScript };
