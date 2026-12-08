import {strict as assert} from 'node:assert';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fingerprint,loadDefinition} from '../receipts/contract.js';
import {decodePacket,packetText} from '../receipts/packet.js';
import {readBundle} from '../receipts/bundle.js';
import {daybook} from '../release/service.js';
import {checkDelivery} from '../release/verify.js';
import {editionFiles,exportEdition} from '../release/export.js';
import {plainReport} from '../release/text.js';
import {batch,day,following,initialBatches,last,local,traffic} from './data.js';

const base = await mkdtemp(join(tmpdir(),'retail-ledger-'));
const directory = join(base,'data');
const definition = loadDefinition(JSON.parse(await readFile(new URL('./shops.json',import.meta.url))));
const scope = {kind:'store',id:'pine',day};
const regional = {kind:'region',id:'city',day};
const service = daybook(directory,definition);

async function packaged(input) {
  const body = packetText(input);
  const name = input.batch+'.ndjson';
  const file = join(base,name);
  await writeFile(file,body);
  const copied = await decodePacket(file);
  assert.deepEqual(copied,input);
  return {name,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')};
}

async function scenario() {
  const initial = initialBatches();
  const ways = await Promise.all(initial.map(packaged));
  const inbox = join(base,'inbox.json');
  await writeFile(inbox,JSON.stringify({format:'retail-inbox-1',packets:ways}));
  const collected = await readBundle(inbox);
  const received = await service.ingestBundle(collected);
  assert.equal(received.receipts.length,14);
  assert.equal(received.registrySequence,14);
  const repeat = await service.ingestBundle(collected);
  assert.equal(repeat.registrySequence,14);
  assert.ok(repeat.receipts.every(row => row.duplicate));
  const pending = await service.preview(scope);
  assert.equal(pending.status,'provisional');
  assert.equal(pending.trade.gross,6500);
  assert.equal(pending.footfall.entries,33);
  assert.equal(pending.campaigns[0].state,'provisional');
  assert.deepEqual(pending.reasons.missing,[{day:last,source:'marketing'}]);
  await assert.rejects(service.publish(regional),{code:'NOT_FINAL'});
  await service.ingest(batch('late-m2','pine','marketing',last));
  const first = await service.publish(scope);
  const city = await service.publish(regional);
  assert.equal(city.report.footfall.entries,37);
  assert.equal(city.report.footfall.passers,160);
  assert.equal(city.report.footfall.entryRate,2313);
  assert.equal(city.report.readyStores,2);
  assert.equal(first.report.campaigns[0].redeemed,1);
  assert.equal(first.report.campaigns[0].sales,3600);
  const correction = batch('adjust-door','pine','traffic',day,[
    traffic('p-first',local(day),100,28,{revision:2}),
  ]);
  assert.equal((await service.ingest(correction)).corrected,1);
  assert.equal((await service.history(scope)).changed,true);
  const second = await service.publish(scope);
  assert.notEqual(first.id,second.id);
  assert.equal(second.previous,first.id);
  assert.equal(second.report.footfall.entries,31);
  assert.equal((await service.publish(scope)).reused,true);
  const reopened = daybook(directory,definition);
  const old = await reopened.read(first.id);
  assert.deepEqual(old.report,first.report);
  const diff = await reopened.compare(first.id,second.id);
  assert.deepEqual(diff.footfall.find(item => item.metric==='entries'),
    {metric:'entries',before:33,after:31,delta:-2});
  assert.deepEqual(diff.sources[0].delivered,['adjust-door']);
  const series = await reopened.series(scope,following,{[day]:first.id});
  assert.equal(series.total,null);
  assert.equal(series.observed.entries,33);
  assert.deepEqual(series.missing,[following]);
  const result = await exportEdition(old,join(base,'published'));
  const summary = await readFile(join(result.directory,'summary.csv'),'utf8');
  const pointer = result.manifest.files.find(item => item.file==='summary.csv');
  assert.equal(pointer.digest,fingerprint(summary));
  assert.match(plainReport(old),/入店 33/);
  assert.equal((await exportEdition(old,join(base,'published'))).reused,true);
  assert.equal((await checkDelivery(result.directory,old,editionFiles)).files.length,5);
  console.log('门店更正前后入店 33 → 31，旧版仍可查；片区正式汇总 37 / 160。');
  console.log('营销核销闭合后 1 笔，归因金额 3600 分；缺报时拒绝发布，补齐后成功。');
  console.log('独立恢复、发布序列缺口、来源追溯和正式导出均通过。');
}

try {
  await scenario();
} finally {
  await rm(base,{recursive:true,force:true});
}
