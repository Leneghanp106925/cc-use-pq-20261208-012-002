import {readdir,readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {resolve,extname} from 'node:path';
import {fingerprint,loadDefinition} from '../receipts/contract.js';

const root = resolve('.');
const profile = loadDefinition(JSON.parse(await readFile('scenarios/shops.json','utf8')));
const files = ['daybook.js'];
for (const folder of ['receipts','daybook','release','scenarios']) {
  const entries = await readdir(folder,{withFileTypes:true});
  for (const entry of entries) {
    if (entry.isFile() && extname(entry.name)==='.js') files.push(folder+'/'+entry.name);
  }
}
files.sort();
const hashes = [];
for (const file of files) {
  const checked = spawnSync(process.execPath,['--check',file],{encoding:'utf8',cwd:root});
  if (checked.error || checked.status!==0) throw new Error('无法构建：'+file+' '+checked.stderr);
  hashes.push({file,content:fingerprint(await readFile(file,'utf8'))});
}
const output = {node:process.version,profile:profile.hash,files:hashes};
await mkdir('daybook-data',{recursive:true});
await writeFile('daybook-data/build.json',JSON.stringify(output,null,2)+'\n');
console.log('构建清单 '+fingerprint(output)+' · '+files.length+' 个模块');
