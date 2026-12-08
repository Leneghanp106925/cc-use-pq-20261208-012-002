import {readFile,readdir,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {Fault,fingerprint,keys,number,requireThat} from '../receipts/contract.js';

const fileKinds = ['campaigns.csv','products.csv','sources.csv','summary.csv','zones.csv'];
const hex = /^[0-9a-f]{64}$/;

async function content(path,limit) {
  const stat = await lstat(path);
  requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.size<=limit,
    'DELIVERY_INTEGRITY','交付中存在非普通文件或长度超限',{file:path});
  const raw = await readFile(path,'utf8');
  requireThat(Buffer.byteLength(raw)===stat.size,'DELIVERY_INTEGRITY','文件长度或编码无效',{file:path});
  return raw;
}

function manifestFormat(data) {
  keys(data,['edition','editionNumber','scope','files'],'日报交付清单');
  requireThat(typeof data.edition==='string' && hex.test(data.edition),
    'DELIVERY_INTEGRITY','交付清单的版本编号无效');
  number(data.editionNumber,1,1000000,'正式版序号');
  requireThat(Array.isArray(data.files) && data.files.length===fileKinds.length,
    'DELIVERY_INTEGRITY','交付文件数量不同');
  const seen = new Set();
  for (const file of data.files) {
    keys(file,['file','bytes','digest'],'交付件');
    requireThat(fileKinds.includes(file.file) && !seen.has(file.file) &&
      typeof file.digest==='string' && hex.test(file.digest),
      'DELIVERY_INTEGRITY','交付件身份重复或校验值无效');
    seen.add(file.file);
    number(file.bytes,1,5000000,'交付件长度');
  }
}

function expectedFrom(edition,manifest) {
  requireThat(edition.report.status==='closed' && manifest.edition===edition.id && manifest.editionNumber===edition.number &&
    fingerprint(manifest.scope)===fingerprint(edition.scope),
    'DELIVERY_IDENTITY','交付目录与已公布的范围、日期或版次不同');
}

export async function checkDelivery(directory,edition, regenerate) {
  const root = resolve(directory);
  const info = await lstat(root);
  requireThat(info.isDirectory() && !info.isSymbolicLink(),'DELIVERY_INTEGRITY','交付路径不是可信本地目录');
  const manifestRaw = await content(join(root,'manifest.json'),65536);
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    throw new Fault('DELIVERY_INTEGRITY','交付清单不是有效的 JSON');
  }
  manifestFormat(manifest);
  expectedFrom(edition,manifest);
  const expected = regenerate(edition);
  const actual = (await readdir(root)).sort();
  const planned = ['manifest.json',...fileKinds].sort();
  requireThat(fingerprint(actual)===fingerprint(planned),'DELIVERY_INTEGRITY','交付目录存在未知文件或缺件');
  const checked = [];
  for (const entry of manifest.files) {
    const reference = expected[entry.file];
    const raw = await content(join(root,entry.file),5000000);
    const digest = fingerprint(raw);
    const bytes = Buffer.byteLength(raw);
    requireThat(entry.bytes===bytes && entry.digest===digest,
      'DELIVERY_INTEGRITY','交付件与清单不一致',{file:entry.file});
    requireThat(reference===raw,'DELIVERY_CONTENT','交付件与正式日报生成结果不一致',{file:entry.file});
    checked.push({file:entry.file,digest,bytes});
  }
  checked.sort((a,b) => a.file.localeCompare(b.file));
  return {edition:edition.id,scope:edition.scope,verified:true,files:checked,
    totalBytes:checked.reduce((sum,row) => sum+row.bytes,0)};
}
