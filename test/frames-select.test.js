// Verifie la selection des cadres, dont le about:blank imbrique de Moodle/H5P. Lancer : node test/frames-select.test.js
const assert = require('assert');
require('../extension/frames.js');
const F = globalThis.__oeFrames;
const top = 'https://moodle.example.edu/mod/h5pactivity/view.php?id=1';
const frames = [
  { frameId: 0, parentFrameId: -1, url: top },
  { frameId: 7, parentFrameId: 0, url: 'https://moodle.example.edu/h5p/embed.php?url=x' },
  { frameId: 9, parentFrameId: 7, url: 'about:blank' },            // contenu H5P ecrit ici
  { frameId: 11, parentFrameId: 0, url: 'https://pub.example.com/ad' },   // autre origine
  { frameId: 12, parentFrameId: 11, url: 'about:blank' },          // sous un cadre ignore
  { frameId: 13, parentFrameId: 0, url: 'data:text/html,hi' }
];
const r = F.selectFrames(frames, top);
assert.deepStrictEqual(r.accepted.map(f => f.frameId), [0, 7, 9]);
assert.deepStrictEqual(r.skipped.map(f => f.frameId), [11, 12, 13]);
assert.strictEqual(r.skipped[0].reason, 'autre origine');
assert.strictEqual(r.skipped[1].reason, 'dans un cadre ignoré');
// ordre inverse (enfant liste avant le parent)
const r2 = F.selectFrames([frames[0], frames[2], frames[1]], top);
assert.deepStrictEqual(r2.accepted.map(f => f.frameId).sort((a, b) => a - b), [0, 7, 9]);
// option : formulaires integres d'autres domaines
const r3 = F.selectFrames(frames, top, { crossOrigin: true });
assert.deepStrictEqual(r3.accepted.map(f => f.frameId), [0, 7, 9, 11, 12]);
assert.strictEqual(r3.accepted.find(f => f.frameId === 11).crossOrigin, true);
assert.strictEqual(r3.accepted.find(f => f.frameId === 7).crossOrigin, false);
assert.deepStrictEqual(r3.skipped.map(f => f.frameId), [13]); // data: reste exclu
console.log('ok: cadres H5P imbriques acceptes, autres origines ignorees, option inter-domaines');
