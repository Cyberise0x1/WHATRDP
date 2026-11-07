const fs=require('fs');
const nodes=JSON.parse(fs.readFileSync('.ua/tmp/ua-arch-filenodes.json','utf8'));
const layers=JSON.parse(fs.readFileSync('.ua/intermediate/layers.json','utf8'));
const inputIds=new Set(nodes.map(n=>n.id));
const seen=new Map();
let dup=[];let bad=[];let total=0;
for(const l of layers){
  if(!/^layer:[a-z0-9-]+$/.test(l.id)) console.log('BAD ID',l.id);
  if(!l.name||!l.description||!Array.isArray(l.nodeIds)||l.nodeIds.length===0) console.log('BAD FIELDS',l.id);
  for(const id of l.nodeIds){total++;if(seen.has(id))dup.push(id);seen.set(id,l.id);if(!inputIds.has(id))bad.push(id);}
}
const missing=[...inputIds].filter(id=>!seen.has(id));
console.log('layers',layers.length,'sum nodeIds',total,'input nodes',inputIds.size);
console.log('duplicates',dup);
console.log('invented ids',bad);
console.log('unassigned',missing);
console.log('per-layer:');layers.forEach(l=>console.log('  ',l.id,l.nodeIds.length));
