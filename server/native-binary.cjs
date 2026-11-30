'use strict';

const fs = require('node:fs');
const path = require('node:path');

function nativeBinary(root, name) {
  if (process.platform !== 'win32') return path.join(root, 'dist', name);
  const packaged = path.join(root, 'dist', 'win', name + '.exe');
  return fs.existsSync(packaged) ? packaged : path.join(root, name + '.exe');
}

module.exports = { nativeBinary };
