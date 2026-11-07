const fs=require('fs');
const U='.ua';
const asm=JSON.parse(fs.readFileSync(`${U}/intermediate/assembled-graph.json`,'utf8'));
const scan=JSON.parse(fs.readFileSync(`${U}/intermediate/scan-result.json`,'utf8'));
let layers=JSON.parse(fs.readFileSync(`${U}/intermediate/layers.json`,'utf8'));
let tour=JSON.parse(fs.readFileSync(`${U}/intermediate/tour.json`,'utf8'));
const nodes=Array.isArray(asm)?asm:asm.nodes;
const edges=asm.edges;
const ids=new Set(nodes.map(n=>n.id));
const PREFIX={'file:':'file','config:':'config','document:':'document','service:':'service','pipeline:':'pipeline','table:':'table','schema:':'schema','resource:':'resource','endpoint:':'endpoint'};
function normId(id){
  for(const p of Object.keys(PREFIX)) if(id.startsWith(p)) return id;
  return 'file:'+id;
}
// unwrap envelopes
if(!Array.isArray(layers)&&layers.layers) layers=layers.layers;
if(!Array.isArray(tour)&&tour.steps) tour=tour.steps;
layers=layers.map(l=>{
  let n=l.nodeIds||l.nodes||[];
  n=n.map(x=>typeof x==='string'?x:(x&&x.id?x.id:String(x)));
  n=n.map(normId).filter(id=>ids.has(id));
  return {id:l.id||('layer:'+(l.name||'x').toLowerCase().replace(/[^a-z0-9]+/g,'-')),name:l.name||l.id,description:l.description||'',nodeIds:[...new Set(n)]};
});
tour=tour.map(s=>{
  let n=s.nodeIds||s.nodesToInspect||[];
  n=n.map(normId).filter(id=>ids.has(id));
  return {order:s.order,title:s.title,description:s.description||s.whyItMatters||'',nodeIds:[...new Set(n)],...(s.languageLesson?{languageLesson:s.languageLesson}:{})};
}).sort((a,b)=>a.order-b.order);
const fileLevelTypes=new Set(Object.values(PREFIX));
const fileNodes=nodes.filter(n=>fileLevelTypes.has(n.type)).map(n=>n.id);
const assigned=new Set(layers.flatMap(l=>l.nodeIds));
const unassigned=fileNodes.filter(id=>!assigned.has(id));
if(unassigned.length){
  // assign to deepest-common-parent-ish fallback layer by path
  let misc=layers.find(l=>l.id==='layer:platform')||layers[0];
  unassigned.forEach(id=>{ if(!misc.nodeIds.includes(id)) misc.nodeIds.push(id); });
  console.log('Assigned '+unassigned.length+' unassigned file nodes to', misc.id);
}
const graph={
  version:'1.0.0',
  project:{
    name:scan.projectName||scan.name,
    languages:scan.languages||[],
    frameworks:scan.frameworks||[],
    description:scan.description||scan.projectDescription||'',
    analyzedAt:new Date().toISOString(),
    gitCommitHash:process.argv[2]
  },
  nodes,edges,layers,tour
};
fs.writeFileSync(`${U}/intermediate/assembled-graph.json`,JSON.stringify(graph,null,2));
console.log('Wrote final graph:',nodes.length,'nodes,',edges.length,'edges,',layers.length,'layers,',tour.length,'tour steps');
