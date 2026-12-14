import test from 'node:test';
import assert from 'node:assert/strict';
import { addBCubedSaveBridge } from './bcubed-save-bridge.mjs';

const loader = '!function(t){try{for(var e=JSON.parse(localStorage.getItem("BCubed.times")),n=0;n<BCubed.LEVELS.length;n++)"number"==typeof e[n]&&(t[n]=e[n])}catch(t){}}(o);var s=';

test('B-Cubed build bridge restores and captures its live progression array', () => {
  const patched = addBCubedSaveBridge(`before${loader}after`);
  assert.ok(patched.includes('JSON.parse(localStorage.getItem("BCubed.times"))'));
  assert.match(patched, /OctoBCubedSave=\{capture:function\(\)\{return o\.slice\(\)\}/);
  assert.match(patched, /o=times\.slice\(\);t\(o\);return true/);
  assert.match(patched, /dispatchEvent\(new Event\("octo:bcubed-save-ready"\)\)/);
  assert.equal(patched.includes(loader), false);
});

test('B-Cubed build bridge can be applied to an already-patched static build', () => {
  const patched = addBCubedSaveBridge(`before${loader}after`);
  assert.equal(addBCubedSaveBridge(patched), patched);
});

test('B-Cubed bridge fails closed when the native save loader changes', () => {
  assert.throws(() => addBCubedSaveBridge('unrecognized game runtime'), /Expected one B-Cubed native save loader/);
  assert.throws(() => addBCubedSaveBridge(`${loader}${loader}`), /found 2/);
});
