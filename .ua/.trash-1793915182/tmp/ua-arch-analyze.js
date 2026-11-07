#!/usr/bin/env node
'use strict';
const fs = require('fs');

function main() {
  const inPath = process.argv[2];
  const outPath = process.argv[3];
  if (!inPath || !outPath) {
    console.error('usage: ua-arch-analyze.js <input.json> <output.json>');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const fileNodes = data.fileNodes || [];
  const importEdges = data.importEdges || [];
  const allEdges = data.allEdges || [];

  const byId = new Map(fileNodes.map((n) => [n.id, n]));

  // ---- A. Directory grouping ----
  // common path prefix over filePaths
  const paths = fileNodes.map((n) => n.filePath);
  function commonPrefixDir(list) {
    const partsList = list.map((p) => p.split('/'));
    let prefix = [];
    for (let i = 0; ; i++) {
      const seg = partsList[0][i];
      if (seg === undefined) break;
      if (partsList.every((p) => p[i] === seg && i < p.length - 1)) prefix.push(seg);
      else break;
    }
    return prefix;
  }
  const prefixParts = commonPrefixDir(paths);
  const prefix = prefixParts.length ? prefixParts.join('/') + '/' : '';

  const directoryGroups = {};
  const dirOf = new Map();
  for (const n of fileNodes) {
    let p = n.filePath;
    if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length);
    const segs = p.split('/');
    let group;
    if (segs.length === 1) group = 'root';
    else group = segs[0];
    dirOf.set(n.id, group);
    (directoryGroups[group] = directoryGroups[group] || []).push(n.id);
  }

  // ---- B. Node type grouping ----
  const nodeTypeGroups = {};
  for (const n of fileNodes) {
    (nodeTypeGroups[n.type] = nodeTypeGroups[n.type] || []).push(n.id);
  }

  // ---- C. adjacency ----
  const fanOut = {}, fanIn = {};
  for (const id of byId.keys()) { fanOut[id] = 0; fanIn[id] = 0; }
  for (const e of importEdges) {
    if (fanOut[e.source] !== undefined) fanOut[e.source]++;
    if (fanIn[e.target] !== undefined) fanIn[e.target]++;
  }

  // ---- E. inter-group import frequency ----
  const interMap = new Map();
  for (const e of importEdges) {
    const a = dirOf.get(e.source), b = dirOf.get(e.target);
    if (a === undefined || b === undefined) continue;
    if (a === b) continue;
    const k = a + ' -> ' + b;
    interMap.set(k, (interMap.get(k) || 0) + 1);
  }
  const interGroupImports = [...interMap.entries()]
    .map(([k, count]) => { const [from, to] = k.split(' -> '); return { from, to, count }; })
    .sort((x, y) => y.count - x.count);

  // ---- F. intra-group density ----
  const intraGroupDensity = {};
  const groupTotal = {}, groupInternal = {};
  for (const g of Object.keys(directoryGroups)) { groupTotal[g] = 0; groupInternal[g] = 0; }
  for (const e of importEdges) {
    const a = dirOf.get(e.source), b = dirOf.get(e.target);
    if (a === undefined || b === undefined) continue;
    groupTotal[a] = (groupTotal[a] || 0) + 1;
    groupTotal[b] = (groupTotal[b] || 0) + 1;
    if (a === b) { groupInternal[a] = (groupInternal[a] || 0) + 1; }
  }
  for (const g of Object.keys(directoryGroups)) {
    const total = groupTotal[g] || 0;
    intraGroupDensity[g] = {
      internalEdges: groupInternal[g] || 0,
      totalEdges: total,
      density: total ? +((groupInternal[g] || 0) / total).toFixed(3) : 0,
    };
  }

  // ---- G. directory pattern matching ----
  const dirPatterns = [
    [/^(routes|api|controllers|endpoints|handlers)$/, 'api'],
    [/^(services|core|lib|domain|logic)$/, 'service'],
    [/^(models|db|data|persistence|repository|entities)$/, 'data'],
    [/^(components|views|pages|ui|layouts|screens)$/, 'ui'],
    [/^(middleware|plugins|interceptors|guards)$/, 'middleware'],
    [/^(utils|helpers|common|shared|tools)$/, 'utility'],
    [/^(config|constants|env|settings)$/, 'config'],
    [/^(__tests__|test|tests|spec|specs)$/, 'test'],
    [/^(types|interfaces|schemas|contracts|dtos)$/, 'types'],
    [/^hooks$/, 'hooks'],
    [/^(store|state|reducers|actions|slices)$/, 'state'],
    [/^(assets|static|public)$/, 'assets'],
    [/^migrations$/, 'data'],
    [/^(management|commands)$/, 'config'],
    [/^templatetags$/, 'utility'],
    [/^signals$/, 'service'],
    [/^serializers$/, 'api'],
    [/^cmd$/, 'entry'],
    [/^internal$/, 'service'],
    [/^pkg$/, 'utility'],
    [/^(dto|request|response)$/, 'types'],
    [/^entity$/, 'data'],
    [/^controller$/, 'api'],
    [/^routers$/, 'api'],
    [/^composables$/, 'service'],
    [/^blueprints$/, 'api'],
    [/^(mailers|jobs|channels)$/, 'service'],
    [/^bin$/, 'entry'],
    [/^(docs|documentation|wiki)$/, 'documentation'],
    [/^(deploy|deployment|infra|infrastructure)$/, 'infrastructure'],
    [/^(\.github|\.gitlab|\.circleci)$/, 'ci-cd'],
    [/^(k8s|kubernetes|helm|charts)$/, 'infrastructure'],
    [/^(terraform|tf)$/, 'infrastructure'],
    [/^docker$/, 'infrastructure'],
    [/^(sql|database|schema)$/, 'data'],
  ];
  const patternMatches = {};
  for (const g of Object.keys(directoryGroups)) {
    let label = null;
    for (const [re, l] of dirPatterns) if (re.test(g)) { label = l; break; }
    if (!label) label = 'unclassified';
    patternMatches[g] = label;
  }
  // file-level patterns
  for (const n of fileNodes) {
    const p = n.filePath;
    let label = null;
    if (/\.(test|spec)\./.test(p) || /test_.*\.py$/.test(p) || /_test\.go$/.test(p) || /Test\.java$/.test(p) || /_spec\.rb$/.test(p) || /Test\.php$/.test(p) || /Tests\.cs$/.test(p)) label = 'test';
    else if (/\.d\.ts$/.test(p)) label = 'types';
    else if (/(^|\/)(index\.ts|index\.js|__init__\.py)$/.test(p)) label = 'entry';
    else if (/(^|\/)(manage\.py)$/.test(p)) label = 'entry';
    else if (/(^|\/)(wsgi|asgi)\.py$/.test(p)) label = 'config';
    else if (/(^|\/)cmd\/.*\/main\.go$/.test(p)) label = 'entry';
    else if (/(^|\/)(main|lib)\.rs$/.test(p)) label = 'entry';
    else if (/(Application\.java|Program\.cs)$/.test(p)) label = 'entry';
    else if (/config\.ru$/.test(p)) label = 'entry';
    else if (/(Cargo\.toml|go\.mod|Gemfile|pom\.xml|build\.gradle|composer\.json)$/.test(p)) label = 'config';
    else if (/(^|\/)(Dockerfile|docker-compose\..*)$/.test(p)) label = 'infrastructure';
    else if (/\.(tf|tfvars)$/.test(p)) label = 'infrastructure';
    else if (/(^|\/)\.github\/workflows\/.*/.test(p) || /\.gitlab-ci\.yml$/.test(p) || /Jenkinsfile$/.test(p)) label = 'ci-cd';
    else if (/\.sql$/.test(p)) label = 'data';
    else if (/\.(graphql|gql|proto)$/.test(p)) label = 'types';
    else if (/\.(md|rst)$/.test(p)) label = 'documentation';
    else if (/Makefile$/.test(p)) label = 'infrastructure';
    if (label) patternMatches[n.id] = label;
  }

  // ---- D. cross-category edges ----
  const crossMap = new Map();
  for (const e of allEdges) {
    const s = byId.get(e.source), t = byId.get(e.target);
    if (!s || !t) continue;
    if (s.type === t.type && s.type === 'file') continue; // keep file->file? include for completeness
    const k = s.type + '|' + t.type + '|' + e.type;
    crossMap.set(k, (crossMap.get(k) || 0) + 1);
  }
  const crossCategoryEdges = [...crossMap.entries()]
    .map(([k, count]) => { const [fromType, toType, edgeType] = k.split('|'); return { fromType, toType, edgeType, count }; })
    .sort((a, b) => b.count - a.count);

  // ---- H. deployment topology ----
  const infraFiles = fileNodes
    .filter((n) => /(Dockerfile|docker-compose|\.tf$|\.tfvars$|k8s|kubernetes|helm|\.github\/workflows\/|\.gitlab-ci\.yml|Jenkinsfile|Makefile)/.test(n.filePath))
    .map((n) => n.filePath);
  const deploymentTopology = {
    hasDockerfile: fileNodes.some((n) => /(^|\/)Dockerfile/.test(n.filePath)),
    hasCompose: fileNodes.some((n) => /docker-compose/.test(n.filePath)),
    hasK8s: fileNodes.some((n) => /(k8s|kubernetes|helm)/.test(n.filePath)),
    hasTerraform: fileNodes.some((n) => /\.tf(vars)?$/.test(n.filePath)),
    hasCI: fileNodes.some((n) => /\.github\/workflows\//.test(n.filePath)),
    infraFiles,
  };

  // ---- I. data pipeline ----
  const dataPipeline = {
    schemaFiles: fileNodes.filter((n) => n.type === 'schema').map((n) => n.filePath),
    migrationFiles: fileNodes.filter((n) => /\.sql$/.test(n.filePath)).map((n) => n.filePath),
    dataModelFiles: fileNodes.filter((n) => (n.tags || []).includes('data-model') || (n.tags || []).includes('schema-definition')).map((n) => n.filePath),
    apiHandlerFiles: fileNodes.filter((n) => (n.tags || []).includes('api-handler')).map((n) => n.filePath),
  };

  // ---- J. doc coverage ----
  const docGroups = new Set();
  for (const n of fileNodes) {
    if (n.type === 'document' || (n.tags || []).includes('documentation')) docGroups.add(dirOf.get(n.id));
  }
  const allGroups = Object.keys(directoryGroups);
  const undocumentedGroups = allGroups.filter((g) => !docGroups.has(g) && !(directoryGroups[g] || []).some((id) => {
    const n = byId.get(id); return n && ((n.tags || []).includes('documentation') || n.type === 'document');
  }));
  const docCoverage = {
    groupsWithDocs: allGroups.length - undocumentedGroups.length,
    totalGroups: allGroups.length,
    coverageRatio: allGroups.length ? +((allGroups.length - undocumentedGroups.length) / allGroups.length).toFixed(2) : 0,
    undocumentedGroups,
  };

  // ---- K. dependency direction ----
  const dirMap = new Map();
  for (const { from, to, count } of interGroupImports) {
    const forward = dirMap.get(from + '->' + to) || 0;
    const backward = dirMap.get(to + '->' + from) || 0;
    // handled by lookup below
  }
  const pairCount = new Map();
  for (const { from, to, count } of interGroupImports) {
    const key = [from, to].sort().join('|');
    pairCount.set(key, (pairCount.get(key) || 0) + count);
  }
  const dependencyDirection = [];
  for (const [key, total] of pairCount.entries()) {
    const [a, b] = key.split('|');
    const ab = interMap.get(a + ' -> ' + b) || 0;
    const ba = interMap.get(b + ' -> ' + a) || 0;
    if (ab === 0 && ba === 0) continue;
    if (ab >= ba) dependencyDirection.push({ dependent: a, dependsOn: b, forward: ab, backward: ba });
    else dependencyDirection.push({ dependent: b, dependsOn: a, forward: ba, backward: ab });
  }
  dependencyDirection.sort((x, y) => (y.forward - y.backward) - (x.forward - x.backward));

  // ---- file stats ----
  const filesPerGroup = {};
  for (const g of allGroups) filesPerGroup[g] = directoryGroups[g].length;
  const nodeTypeCounts = {};
  for (const t of Object.keys(nodeTypeGroups)) nodeTypeCounts[t] = nodeTypeGroups[t].length;

  const out = {
    scriptCompleted: true,
    commonPrefix: prefix,
    directoryGroups,
    nodeTypeGroups,
    crossCategoryEdges,
    interGroupImports,
    intraGroupDensity,
    patternMatches,
    deploymentTopology,
    dataPipeline,
    docCoverage,
    dependencyDirection,
    fileStats: {
      totalFileNodes: fileNodes.length,
      filesPerGroup,
      nodeTypeCounts,
    },
    fileFanIn: Object.fromEntries(Object.entries(fanIn).sort((a, b) => b[1] - a[1]).slice(0, 30)),
    fileFanOut: Object.fromEntries(Object.entries(fanOut).sort((a, b) => b[1] - a[1]).slice(0, 30)),
    zeroFanIn: Object.entries(fanIn).filter(([, v]) => v === 0).map(([k]) => k),
    zeroFanOut: Object.entries(fanOut).filter(([, v]) => v === 0).map(([k]) => k),
  };
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log('OK totalFileNodes=' + fileNodes.length);
}

try { main(); } catch (e) { console.error(e && e.stack || String(e)); process.exit(1); }
