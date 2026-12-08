import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {loadDefinition,fingerprint} from '../receipts/contract.js';
import {daybook} from '../release/service.js';
import {openWorkspace,recoverLock} from '../release/storage.js';
import {checkDelivery} from '../release/verify.js';
import {editionFiles,exportEdition} from '../release/export.js';
import {plainReport} from '../release/text.js';
import {batch,day,following,last,local,traffic,sale,initialBatches} from '../scenarios/data.js';

const raw = JSON.parse(await readFile(new URL('../scenarios/shops.json',import.meta.url)));
const definition = loadDefinition(raw);
const pine = {kind:'store',id:'pine',day};
const city = {kind:'region',id:'city',day};

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(),'daily-verify-'));
  t.after(() => rm(path,{recursive:true,force:true}));
  return path;
}
async function dataset(app) {
  const rows = [...initialBatches(),batch('last-close','pine','marketing',last)];
  const outcome = await app.ingestBundle(rows);
  assert.equal(outcome.registrySequence,15);
}

test('尚未闭合的未来营销支撑源阻止正式发布，单独客流和 POS 仍可观察',async t => {
  const path = await folder(t);
  const app = daybook(path,definition);
  await app.ingestBundle(initialBatches());
  const current = await app.preview(pine);
  assert.equal(current.footfall.entries,33);
  assert.equal(current.trade.net,6500);
  assert.equal(current.status,'provisional');
  assert.equal(current.campaigns[0].redeemed,1);
  assert.equal(current.campaigns[0].state,'provisional');
  await assert.rejects(app.publish(pine),{code:'NOT_FINAL'});
  await assert.rejects(app.publish(city),{code:'NOT_FINAL'});
  assert.deepEqual((await app.history(pine)).editions,[]);
  assert.equal((await app.closeout(city)).cases[0].day,last);
  await app.ingest(batch('last','pine','marketing',last));
  const first = await app.publish(pine);
  assert.equal(first.number,1);
  assert.equal(first.report.campaigns[0].state,'closed');
  assert.equal((await app.publish(city)).report.readyStores,2);
});

test('当前预览、已公布版与来源修订并存，重放后历史版本仍可读',async t => {
  const path = await folder(t);
  const app = daybook(path,definition);
  await dataset(app);
  const first = await app.publish(pine);
  assert.equal(first.report.footfall.entries,33);
  const stable = await app.publish(pine);
  assert.equal(stable.reused,true);
  assert.equal(stable.id,first.id);
  await app.ingest(batch('traffic-edit','pine','traffic',day,[traffic('p-first',local(day),100,15,{revision:2})]));
  assert.equal((await app.preview(pine)).footfall.entries,18);
  const interim = await app.history(pine);
  assert.equal(interim.latest,first.id);
  assert.equal(interim.changed,true);
  assert.deepEqual(interim.possibleSources,['pine/'+day+'/traffic']);
  const second = await app.publish(pine);
  assert.equal(second.previous,first.id);
  const restored = daybook(path,definition);
  const old = await restored.read(first.id);
  const next = await restored.read(second.id);
  assert.equal(old.report.footfall.entries,33);
  assert.equal(next.report.footfall.entries,18);
  assert.equal(next.proof,(await app.closeout(pine)).proof);
  assert.deepEqual((await restored.history(pine)).editions.map(record => record.number),[2,1]);
  const compared = await restored.compare(first.id,second.id);
  assert.deepEqual(compared.footfall.find(row => row.metric==='entries'),
    {metric:'entries',before:33,after:18,delta:-15});
  assert.equal(compared.sources[0].partition,'pine/'+day+'/traffic');
  assert.deepEqual(compared.sources[0].delivered,['traffic-edit']);
  assert.ok(compared.alerts.some(item => item.identity==='LOW_ENTRY_RATE' && item.appeared));
  await assert.rejects(restored.compare(second.id,first.id),{code:'COMPARISON_SCOPE'});
  await assert.rejects(restored.compare(first.id,(await restored.publish(city)).id),{code:'COMPARISON_SCOPE'});
});

test('发布序列保留缺日与历史版，使用同期分母而非平均比例',async t => {
  const path = await folder(t);
  const app = daybook(path,definition);
  await dataset(app);
  const first = await app.publish(pine);
  await app.ingest(batch('tomorrow-traffic','pine','traffic',following,[traffic('next',local(following),50,12)]));
  const other = await app.publish({...pine,day:following});
  assert.equal(other.report.trade.net,-900);
  const two = await app.series(pine,following);
  assert.equal(two.total.passers,170);
  assert.equal(two.total.entries,45);
  assert.equal(two.total.entryRate,2647);
  assert.equal(two.total.net,5600);
  assert.equal(two.changes.length,1);
  assert.equal(two.changes[0].entries,-21);
  assert.equal(two.campaigns[0].redemptions,1);
  const range = await app.series(pine,last);
  assert.deepEqual(range.missing,[last]);
  assert.equal(range.total,null);
  assert.equal(range.observed.net,5600);
  await app.ingest(batch('changed','pine','traffic',day,[traffic('p-first',local(day),100,10,{revision:2})]));
  await app.publish(pine);
  const pinned = await app.series(pine,following,{[day]:first.id});
  assert.equal(pinned.total.entries,45);
  await assert.rejects(app.series(pine,following,{[day]:other.id}),{code:'SERIES_SCOPE'});
  await assert.rejects(app.series(pine,following,{[day]:'__proto__'}),{code:'INPUT'});
});

test('导出目录带版本与校验测量，已有版本可重复而损坏版本可被区分',async t => {
  const path = await folder(t);
  const app = daybook(join(path,'registry'),definition);
  await dataset(app);
  const edition = await app.publish(pine);
  const first = await exportEdition(edition,join(path,'out'));
  assert.equal(first.reused,false);
  assert.equal(first.manifest.edition,edition.id);
  const names = await readdir(first.directory);
  assert.deepEqual(names.sort(),['campaigns.csv','manifest.json','products.csv','sources.csv','summary.csv','zones.csv']);
  const detail = await readFile(join(first.directory,'summary.csv'),'utf8');
  assert.ok(detail.startsWith('\ufeff'));
  assert.match(detail,/"pine","2026-12-04",1,120,33,2750,6500,0,6500/);
  const marketing = await readFile(join(first.directory,'campaigns.csv'),'utf8');
  assert.match(marketing,/"winter","2026-12-06","closed",1,1,1,1,3600,10000/);
  assert.match(plainReport(edition),/实收净额 65\.00 元/);
  const both = await Promise.all([exportEdition(edition,join(path,'out')),exportEdition(edition,join(path,'out'))]);
  assert.ok(both.every(result => result.reused && result.directory===first.directory));
  await writeFile(join(first.directory,'summary.csv'),'corrupted');
  await assert.rejects(exportEdition(edition,join(path,'out')),{code:'EXPORT_CONFLICT'});
  const current = await readFile(join(first.directory,'summary.csv'),'utf8');
  assert.equal(current,'corrupted');
  assert.equal((await readdir(join(path,'out'))).length,1);
});

test('写失败之后仍能读原快照并重试相同批次',async t => {
  const path = await folder(t);
  let enabled = true;
  const app = daybook(path,definition,{async save() {
    if (enabled) throw new Error('模拟写入失败');
  }});
  const item = batch('retry','pine','pos',day,[sale('one',local(day),500)]);
  await assert.rejects(app.ingest(item),/模拟写入失败/);
  assert.equal((await app.trace('pine',day))[1].sequence,null);
  enabled = false;
  const restarted = daybook(path,definition);
  const receipt = await restarted.ingest(item);
  assert.equal(receipt.sequence,1);
  assert.equal(receipt.duplicate,undefined);
  assert.equal((await restarted.trace('pine',day))[1].events[0].id,'one');
});

test('口径和存档摘要变化使恢复失败，保证旧期口径不能原地覆盖',async t => {
  const path = await folder(t);
  await daybook(path,definition).ingest(batch('seed','pine','pos',day));
  const changed = structuredClone(raw);
  changed.stores[0].cutover++;
  await assert.rejects(daybook(path,loadDefinition(changed)).preview(pine),{code:'DEFINITION_CHANGED'});
  const state = await openWorkspace(path,definition).state();
  const file = join(path,'daybook.json');
  await writeFile(file,JSON.stringify({payload:{...state,schema:2},digest:fingerprint(state)}));
  await assert.rejects(daybook(path,definition).preview(pine),{code:'ARCHIVE_INTEGRITY'});
  assert.equal((await readdir(path)).includes('.writing'),false);
});

test('不同进程并发收件只登记一次，落盘后可重播',async t => {
  const path = await folder(t);
  const file = join(path,'same.json');
  await writeFile(file,JSON.stringify(batch('parallel','pine','pos',day,[sale('s',local(day),450)])));
  const args = ['daybook.js','scenarios/shops.json',join(path,'state'),'ingest',file];
  async function execute() {
    const proc = spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});
    let output = '';
    let error = '';
    proc.stdout.on('data',chunk => output+=chunk);
    proc.stderr.on('data',chunk => error+=chunk);
    const [status] = await once(proc,'close');
    assert.equal(status,0,error);
    return JSON.parse(output);
  }
  const results = await Promise.all([execute(),execute(),execute()]);
  assert.equal(results.filter(item => item.duplicate).length,2);
  assert.ok(results.every(item => item.sequence===1));
  const browse = daybook(join(path,'state'),definition);
  assert.equal((await browse.preview(pine)).observed.trade.gross,450);
});

test('有效写锁受保护，遗留锁可恢复而不改收件和报告',async t => {
  const path = await folder(t);
  const directory = join(path,'.writing');
  await mkdir(directory);
  await writeFile(join(directory,'owner'),String(process.pid)+'\n');
  const app = daybook(path,definition,{wait:35});
  await assert.rejects(recoverLock(path),{code:'BUSY'});
  await assert.rejects(app.ingest(batch('lock','pine','pos',day)),{code:'BUSY'});
  await writeFile(join(directory,'owner'),'2147483646\n');
  assert.deepEqual(await recoverLock(path),{recovered:true,pid:2147483646});
  assert.equal((await app.ingest(batch('lock','pine','pos',day))).sequence,1);
  assert.deepEqual(await readdir(path),['daybook.json']);
});

test('正式日报可独立复验交付件，即使有人一同改了文件和自报清单',async t => {
  const path = await folder(t);
  const app = daybook(join(path,'data'),definition);
  await dataset(app);
  const edition = await app.publish(pine);
  const output = await exportEdition(edition,join(path,'delivery'));
  const verified = await checkDelivery(output.directory,edition,editionFiles);
  assert.equal(verified.files.length,5);
  assert.equal(verified.verified,true);
  assert.equal(verified.totalBytes,verified.files.reduce((n,item) => n+item.bytes,0));
  const record = join(output.directory,'summary.csv');
  const canonical = await readFile(record,'utf8');
  const different = canonical.replace('6500','6000');
  await writeFile(record,different);
  await assert.rejects(checkDelivery(output.directory,edition,editionFiles),{code:'DELIVERY_INTEGRITY'});
  const metadata = join(output.directory,'manifest.json');
  const saved = JSON.parse(await readFile(metadata,'utf8'));
  const changed = saved.files.find(item => item.file==='summary.csv');
  changed.digest = fingerprint(different);
  changed.bytes = Buffer.byteLength(different);
  await writeFile(metadata,JSON.stringify(saved));
  await assert.rejects(checkDelivery(output.directory,edition,editionFiles),{code:'DELIVERY_CONTENT'});
});

test('来源凭证区分曾经被正式使用和当前已被换掉的事件',async t => {
  const path = await folder(t);
  const app = daybook(path,definition);
  await dataset(app);
  const first = await app.publish(pine);
  const before = await app.sourceProof('visits-p');
  assert.equal(before.currentSource.retained.length,2);
  assert.deepEqual(before.published.map(row => row.id),[first.id]);
  await app.ingest(batch('replacement','pine','traffic',day,[traffic('p-first',local(day),100,14,{revision:2})]));
  const second = await app.publish(pine);
  const result = await app.sourceProof('visits-p');
  assert.deepEqual(result.currentSource.retained.map(row => row.id),['p-side']);
  assert.equal(result.currentSource.replaced,1);
  assert.ok(result.published[0].included && !result.published[0].current);
  assert.ok(result.published[1].included && result.published[1].current);
  assert.equal(result.published[1].id,second.id);
  await assert.rejects(app.sourceProof('missing'),{code:'UNKNOWN_BATCH'});
});
