const fs=require('fs');
const input=JSON.parse(fs.readFileSync('.ua/tmp/ua-arch-input.json','utf8'));
const nodes=input.fileNodes, edges=input.importEdges;
const byId=new Map(nodes.map(n=>[n.id,n]));
function sub(p){
  if(p.startsWith('src/app/api/')) return 'src/app/api';
  if(p.startsWith('src/app/')) return 'src/app (pages/layouts)';
  if(p.startsWith('src/components/')) return 'src/components';
  if(p.startsWith('src/lib/storage/')) return 'src/lib/storage';
  if(p.startsWith('src/lib/')) return 'src/lib';
  if(p.startsWith('src/workflows/')) return 'src/workflows';
  if(p.startsWith('tests/')) return 'tests';
  if(p.startsWith('scripts/')) return 'scripts';
  if(p.startsWith('migrations/')) return 'migrations';
  if(p.startsWith('.github/')) return '.github';
  if(p.startsWith('docs/')) return 'docs';
  if(p.startsWith('.agents/')) return '.agents';
  return 'root';
}
const groups={};
for(const n of nodes){const g=sub(n.filePath);(groups[g]=groups[g]||[]).push(n.id);}
const m=new Map();
for(const e of edges){const a=sub(byId.get(e.source).filePath),b=sub(byId.get(e.target).filePath);if(a===b)continue;const k=a+' -> '+b;m.set(k,(m.get(k)||0)+1);}
console.log('GROUP SIZES');for(const g of Object.keys(groups))console.log(' ',g,groups[g].length);
console.log('INTER-SUBGROUP IMPORTS (desc)');
[...m.entries()].sort((x,y)=>y[1]-x[1]).forEach(([k,v])=>console.log(' ',k,v));
// who imports from src/lib and src/lib/storage (fan-in by subgroup)
const inMap=new Map();
for(const e of edges){const b=sub(byId.get(e.target).filePath);inMap.set(b,(inMap.get(b)||0)+1);}
console.log('FAN-IN BY SUBGROUP');[...inMap.entries()].sort((x,y)=>y[1]-x[1]).forEach(([k,v])=>console.log(' ',k,v));
