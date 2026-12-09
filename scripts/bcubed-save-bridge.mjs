const SAVE_LOAD_MARKER = '!function(t){try{for(var e=JSON.parse(localStorage.getItem("BCubed.times")),n=0;n<BCubed.LEVELS.length;n++)"number"==typeof e[n]&&(t[n]=e[n])}catch(t){}}(o);var s=';
const SAVE_BRIDGE = '!function(t){try{for(var e=JSON.parse(localStorage.getItem("BCubed.times")),n=0;n<BCubed.LEVELS.length;n++)"number"==typeof e[n]&&(t[n]=e[n])}catch(t){}}(o);window.OctoBCubedSave={capture:function(){return o.slice()},restore:function(times){if(!Array.isArray(times)||times.length!==o.length||times.some(function(value){return !Number.isInteger(value)||value < -1 || value > 86400}))return false;o=times.slice();t(o);return true}};window.dispatchEvent(new Event("octo:bcubed-save-ready"));var s=';

export function addBCubedSaveBridge(source) {
  const occurrences = source.split(SAVE_LOAD_MARKER).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one B-Cubed native save loader; found ${occurrences}.`);
  }
  return source.replace(SAVE_LOAD_MARKER, SAVE_BRIDGE);
}
