// samples/sample-userdata.json から samples/sample-userdata.js を再生成する
'use strict';
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const j = JSON.parse(fs.readFileSync(path.join(root, 'samples/sample-userdata.json'), 'utf8'));
fs.writeFileSync(path.join(root, 'samples/sample-userdata.js'), "/* 自動生成:samples/sample-userdata.json と同内容(file:// でも読み込めるようスクリプト化)。scripts/build-sample.js で再生成 */\n(function (g) { (g.SES || (g.SES = {})).sampleUserData = " + JSON.stringify(j, null, 2) + "; })(typeof globalThis !== 'undefined' ? globalThis : this);\n");
console.log('generated samples/sample-userdata.js');
