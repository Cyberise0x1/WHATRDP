#!/usr/bin/env node
/* Phase 1 graph topology analysis for tour design. */
'use strict';
const fs = require('fs');

function main() {
  const inPath = process.argv[2];
  const outPath = process.argv[3];
  if (!inPath || !outPath) {
    console.error('usage: node ua-tour-analyze.js <input.json> <output.json>');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const nodes = data.nodes || [];
  const edges = data.edges || [];
  const layers = data.layers || [];

  const byId = new Map();
  for (const n of nodes) byId.set(n.id, n);

  const fanIn = new Map();
  const fanOut = new Map();
  for (const n of nodes) { fanIn.set(n.id, 0); fanOut.set(n.id, 0); }
  for (const e of edges) {
    if (fanOut.has(e.source)) fanOut.set(e.source, fanOut.get(e.source) + 1);
    if (fanIn.has(e.target)) fanIn.set(e.target, fanIn.get(e.target) + 1);
  }

  const rankDesc = (m) => [...m.entries()]
    .filter(([id]) => byId.has(id))
    .map(([id, v]) => ({ id, name: byId.get(id).name, value: v }))
    .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));

  const fanInRanking = rankDesc(fanIn).slice(0, 20).map(r => ({ id: r.id, name: r.name, fanIn: r.value }));
  const fanOutRanking = rankDesc(fanOut).slice(0, 20).map(r => ({ id: r.id, name: r.name, fanOut: r.value }));

  // C. Entry point candidates
  const ENTRY = new Set(['index.ts','index.js','main.ts','main.js','app.ts','app.js','server.ts','server.js',
    'mod.rs','main.go','main.py','main.rs','manage.py','app.py','wsgi.py','asgi.py','run.py','__main__.py',
    'Application.java','Main.java','Program.cs','config.ru','index.php','App.swift','Application.kt','main.cpp','main.c']);
  // Percentile thresholds are computed over code nodes that participate in
  // imports/calls edges; otherwise zero-degree config/doc nodes dominate them.
  const codeEdgeNodes = new Set();
  for (const e of edges) {
    if (e.type !== 'imports' && e.type !== 'calls') continue;
    codeEdgeNodes.add(e.source);
    codeEdgeNodes.add(e.target);
  }
  const outVals = [...fanOut.entries()].filter(([id]) => codeEdgeNodes.has(id)).map(([, v]) => v).sort((a, b) => a - b);
  const inVals = [...fanIn.entries()].filter(([id]) => codeEdgeNodes.has(id)).map(([, v]) => v).sort((a, b) => a - b);
  const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))] : 0;
  const highFanOut = pct(outVals, 0.9);
  const lowFanIn = pct(inVals, 0.25);

  const candidates = [];
  for (const n of nodes) {
    let score = 0;
    const depth = (n.filePath || '').split('/').length;
    if (n.type === 'document') {
      if ((n.filePath || '') === 'README.md') score += 5;
      else if (!(n.filePath || '').includes('/') && (n.filePath || '').endsWith('.md')) score += 2;
    } else {
      if (!codeEdgeNodes.has(n.id)) continue; // only files wired into the code graph
      if (ENTRY.has(n.name)) score += 3;
      if (depth <= 2) score += 1;
      if ((fanOut.get(n.id) || 0) >= highFanOut) score += 1;
      if ((fanIn.get(n.id) || 0) <= lowFanIn) score += 1;
    }
    if (score > 0) candidates.push({ id: n.id, name: n.name, score, summary: n.summary });
  }
  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const entryPointCandidates = candidates.slice(0, 5);

  // D. BFS from top code entry point following imports/calls
  const codeEntry = candidates.find(c => (byId.get(c.id) || {}).type !== 'document');
  const adj = new Map();
  for (const e of edges) {
    if (e.type !== 'imports' && e.type !== 'calls') continue;
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source).push(e.target);
  }
  const start = codeEntry ? codeEntry.id : null;
  const order = [];
  const depthMap = {};
  if (start) {
    const q = [start];
    depthMap[start] = 0;
    const seen = new Set([start]);
    while (q.length) {
      const cur = q.shift();
      order.push(cur);
      for (const nxt of (adj.get(cur) || [])) {
        if (seen.has(nxt)) continue;
        seen.add(nxt);
        depthMap[nxt] = depthMap[cur] + 1;
        q.push(nxt);
      }
    }
  }
  const byDepth = {};
  for (const id of order) {
    const d = String(depthMap[id]);
    (byDepth[d] = byDepth[d] || []).push(id);
  }

  // E. Non-code inventory
  const nonCodeFiles = { documentation: [], infrastructure: [], data: [], config: [] };
  for (const n of nodes) {
    const rec = { id: n.id, name: n.name, type: n.type, summary: n.summary };
    if (n.type === 'document') nonCodeFiles.documentation.push(rec);
    else if (['service', 'pipeline', 'resource'].includes(n.type)) nonCodeFiles.infrastructure.push(rec);
    else if (['table', 'schema', 'endpoint'].includes(n.type)) nonCodeFiles.data.push(rec);
    else if (n.type === 'config') nonCodeFiles.config.push(rec);
  }

  // F. Clusters: bidirectional pairs, expanded by 2+ members
  const edgeSet = new Set(edges.map(e => e.source + '\u0000' + e.target));
  const pairSeen = new Set();
  const clusters = [];
  const neighbors = new Map();
  for (const e of edges) {
    if (!neighbors.has(e.source)) neighbors.set(e.source, new Set());
    neighbors.get(e.source).add(e.target);
  }
  for (const e of edges) {
    if (!edgeSet.has(e.target + '\u0000' + e.source)) continue;
    const key = [e.source, e.target].sort().join('\u0000');
    if (pairSeen.has(key)) continue;
    pairSeen.add(key);
    const members = new Set([e.source, e.target]);
    let changed = true;
    while (changed && members.size < 5) {
      changed = false;
      for (const cand of nodes.map(n => n.id)) {
        if (members.has(cand)) continue;
        const nb = neighbors.get(cand) || new Set();
        let links = 0;
        for (const m of members) if (nb.has(m)) links++;
        if (links >= 2) { members.add(cand); changed = true; if (members.size >= 5) break; }
      }
    }
    const arr = [...members];
    let edgeCount = 0;
    for (const e2 of edges) if (members.has(e2.source) && members.has(e2.target)) edgeCount++;
    clusters.push({ nodes: arr, edgeCount });
  }
  clusters.sort((a, b) => b.edgeCount - a.edgeCount);
  const topClusters = clusters.slice(0, 10);

  // H. Summary index
  const nodeSummaryIndex = {};
  for (const n of nodes) nodeSummaryIndex[n.id] = { name: n.name, type: n.type, summary: n.summary };

  const out = {
    scriptCompleted: true,
    entryPointCandidates,
    fanInRanking,
    fanOutRanking,
    bfsTraversal: { startNode: start, order, depthMap, byDepth },
    nonCodeFiles,
    clusters: topClusters,
    layers: { count: layers.length, list: layers },
    nodeSummaryIndex,
    totalNodes: nodes.length,
    totalEdges: edges.length
  };
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log('wrote ' + outPath);
}

try { main(); } catch (err) { console.error(err && err.stack || String(err)); process.exit(1); }
