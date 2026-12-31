// Comparación reproducible del camino caliente de Series; no mide red ni renderizado DOM.
'use strict';
const { performance } = require('node:perf_hooks');
const { buildIndex } = require('../../public/catalog-index');
const assert = require('node:assert/strict');
const showCount = 1500;
const items = [
  ...Array.from({length:100000}, (_, i) => ({id:'music'+i, kind:'audio'})),
  ...Array.from({length:30000}, (_, i) => ({id:'episode'+i, showId:'show'+(i%showCount), season:1, episode:Math.floor(i/showCount)+1})),
];
const shows = Array.from({length:showCount}, (_,i) => 'show'+i);
const original = () => shows.map(id => items.filter(item => item.showId === id).length);
const improved = () => {
  const index = buildIndex(items);
  return shows.map(id => index.forShow(id).length);
};
const index = buildIndex(items);
const warm = () => shows.map(id => index.forShow(id).length);
assert.deepEqual(improved(),original());
assert.deepEqual(warm(),original());
function median(fn) {
  fn();
  const values=[];
  for(let i=0;i<5;i++){const t=performance.now();fn();values.push(performance.now()-t);}
  return values.sort((a,b)=>a-b)[2];
}
const before=median(original), cold=median(improved), hot=median(warm);
console.log(JSON.stringify({items:items.length,shows:showCount,medianRuns:5,beforeMs:before,coldMs:cold,warmMs:hot,coldSpeedup:before/cold,warmSpeedup:before/hot},null,2));
