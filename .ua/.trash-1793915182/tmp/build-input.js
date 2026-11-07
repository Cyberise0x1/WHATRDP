const fs = require('fs');
const dir = '/home/runner/workspace/.ua/tmp';
const fileNodes = JSON.parse(fs.readFileSync(dir + '/ua-arch-filenodes.json', 'utf8'));
const importEdges = JSON.parse(fs.readFileSync(dir + '/ua-arch-importedges.json', 'utf8'));
const allEdges = JSON.parse(fs.readFileSync(dir + '/ua-arch-alledges.json', 'utf8'));
fs.writeFileSync(dir + '/ua-arch-input.json', JSON.stringify({ fileNodes, importEdges, allEdges }, null, 2));
console.log('fileNodes', fileNodes.length, 'importEdges', importEdges.length, 'allEdges', allEdges.length);
