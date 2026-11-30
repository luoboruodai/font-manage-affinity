'use strict';

// This function runs inside Affinity's scripting SDK.
function outlineTools() {
  function describe(nodes, outlineTag) {
    const available = node => node.isEditable !== false && node.isLocalEditable !== false
      && node.isLocked !== true && node.isVisible !== false;
    const marked = nodes.filter(node => outlineTag(node));
    const allEditable = nodes.every(available);
    if (!allEditable) return { mode: '', reason: '选区包含锁定或隐藏的图层' };
    if (marked.length) {
      return marked.length === nodes.length
        ? { mode: 'recorded', count: marked.length }
        : { mode: '', reason: '请单独选择带转曲记录的图层' };
    }
    if (!nodes.length || nodes.every(node => node.isTextNode)) return { mode: '' };
    const leaves = [];
    let hiddenChildren = false;
    function collect(node) {
      if (node.isVisible === false) { hiddenChildren = true; return true; }
      if (!available(node) || node.isArtboardEnabled || node.enclosures?.all.toArray().length) return false;
      const children = node.children.toArray();
      if (node.isGroupNode) return children.length > 0 && children.every(collect);
      if (!node.isPolyCurveNode || children.length) return false;
      leaves.push(node);
      return true;
    }
    if (!nodes.every(collect) || !leaves.length) return { mode: '', reason: '请选择文字轮廓或只含字形的曲线组' };
    if (!nodes.every(node => node.parent.isSameNode(nodes[0].parent))) {
      return { mode: '', reason: '请选择同一父层中的文字曲线' };
    }
    return { mode: 'match', count: leaves.length, leaves, hiddenChildren };
  }

  function geometry(leaves) {
    return leaves.map(node => {
      const xf = node.curvesInterface.domainTransform;
      const point = value => {
        const p = xf.applyToPoint(value);
        return [p.x, p.y];
      };
      const curves = Array.from(node.polyCurve, curve => {
        if (!curve.isClosed) throw Error('选区包含开放曲线。请选择完整的文字轮廓。');
        const segments = [];
        let start;
        for (const b of curve.beziers) {
          if (!start) start = point(b.start);
          segments.push([...point(b.c1), ...point(b.c2), ...point(b.end)]);
        }
        if (!start) throw Error('曲线路径为空。');
        return { start, segments };
      });
      if (!curves.length) throw Error('曲线中没有可识别的轮廓。');
      return { curves };
    });
  }

  function solidFill(nodes, leaves) {
    let key, descriptor;
    function simple(node) {
      if (node.isVisible === false) return;
      if (node.globalOpacity !== 1 || node.fillOpacity !== 1 ||
          node.layerEffectsInterface.hasAnyVisibleEffects || node.blendMode?.value ||
          node.transparencyFillDescriptor?.fill?.[Symbol.toStringTag] !== 'NoFill') {
        throw Error('选区带有透明度、混合或图层效果，无法保留外观。');
      }
      if (node.isGroupNode) node.children.toArray().forEach(simple);
    }
    nodes.forEach(simple);
    for (const leaf of leaves) {
      const desc = leaf.brushFillDescriptor;
      if (desc?.fill?.[Symbol.toStringTag] !== 'SolidFill' || leaf.penFillDescriptor?.fill?.[Symbol.toStringTag] !== 'NoFill') {
        throw Error('目前可逆向单色、无描边的文字轮廓。');
      }
      const color = JSON.stringify(desc.fill.colour.rgba16);
      if (key !== undefined && key !== color) throw Error('选区包含多种填色，请分别选择同色文字。');
      key = color;
      descriptor = desc;
    }
    return descriptor;
  }
  return { describe, geometry, solidFill };
}

module.exports = { outlineTools };
