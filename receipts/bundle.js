import {createReadStream} from 'node:fs';
import {lstat,readFile} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {decodePacket} from './packet.js';
import {keys,number,requireThat} from './contract.js';

const namePattern = /^[a-z0-9][a-z0-9._-]{0,78}\.ndjson$/;
const hex = /^[a-f0-9]{64}$/;

async function digested(path,maximum) {
  const verifier = createHash('sha256');
  let bytes = 0;
  const stream = createReadStream(path);
  for await (const chunk of stream) {
    bytes += chunk.length;
    requireThat(bytes<=maximum,'BUNDLE_LIMIT','交接件超过登记长度');
    verifier.update(chunk);
  }
  return {digest:verifier.digest('hex'),bytes};
}

function manifest(value) {
  keys(value,['format','packets'],'交接清单');
  requireThat(value.format==='retail-inbox-1' && Array.isArray(value.packets) &&
    value.packets.length>=1 && value.packets.length<=50,
    'BUNDLE_FORMAT','交接清单协议或件数不合格');
  const names = new Set();
  let byteCount = 0;
  return value.packets.map(item => {
    keys(item,['name','bytes','sha256'],'交接件');
    requireThat(typeof item.name==='string' && namePattern.test(item.name) && !names.has(item.name) &&
      typeof item.sha256==='string' && hex.test(item.sha256),'BUNDLE_FORMAT','交接件名称或摘要无效');
    names.add(item.name);
    const bytes = number(item.bytes,1,15_000_000,'交接件字节');
    byteCount += bytes;
    requireThat(byteCount<=36_000_000,'BUNDLE_LIMIT','所有交接件的登记字节总量超限');
    return {name:item.name,bytes,sha256:item.sha256};
  });
}

export async function readBundle(filename) {
  const directory = dirname(resolve(filename));
  const raw = await readFile(filename);
  requireThat(raw.length<=15000,'BUNDLE_LIMIT','收件清单太大');
  const entries = manifest(JSON.parse(raw.toString('utf8')));
  const collected = [];
  const batches = new Set();
  for (const entry of entries) {
    const path = join(directory,entry.name);
    const info = await lstat(path);
    requireThat(info.isFile() && !info.isSymbolicLink() && info.size===entry.bytes,
      'BUNDLE_INTEGRITY','交接件不是符合登记的普通文件',{name:entry.name});
    const first = await digested(path,entry.bytes);
    requireThat(first.bytes===entry.bytes && first.digest===entry.sha256,
      'BUNDLE_INTEGRITY','交接件字节或摘要不一致',{name:entry.name});
    const packet = await decodePacket(path);
    const second = await digested(path,entry.bytes);
    requireThat(second.bytes===first.bytes && second.digest===first.digest,
      'BUNDLE_INTEGRITY','校验期间交接件内容发生变动',{name:entry.name});
    requireThat(!batches.has(packet.batch),'BUNDLE_FORMAT','本次交接的批次号重复');
    batches.add(packet.batch);
    collected.push(packet);
  }
  return collected;
}
