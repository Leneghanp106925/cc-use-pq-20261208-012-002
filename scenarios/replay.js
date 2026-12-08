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
import {plainReport,plainReview} from '../release/text.js';
import {batch,day,following,initialBatches,last,local,refund,traffic} from './data.js';

const base = await mkdtemp(join(tmpdir(),'retail-ledger-'));
const directory = join(base,'data');
const definition = loadDefinition(JSON.parse(await readFile(new URL('./shops.json',import.meta.url))));
const scope = {kind:'store',id:'pine',day};
const regional = {kind:'region',id:'city',day};
const service = daybook(directory,definition);

async function packaged(input,target) {
  const body = packetText(input);
  const name = input.batch+'.ndjson';
  const file = join(target ?? base,name);
  await writeFile(file,body);
  const copied = await decodePacket(file);
  assert.deepEqual(copied,input);
  return {name,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')};
}

async function scenario() {
  const initial = initialBatches();
  const ways = await Promise.all(initial.map(item => packaged(item)));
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

async function reviewScenario() {
  // 独立的复盘工作区：实际收件（packet/bundle）→ 复盘发布 → 后到退款 → 修订
  const root = await mkdtemp(join(tmpdir(),'retail-review-'));
  try {
    const directory = join(root,'data');
    const app = daybook(directory,definition);
    const packets = [...initialBatches(),
      batch('last-close','pine','marketing',last),
      batch('post-close','pine','pos','2026-12-07')];
    const ways = await Promise.all(packets.map(item => packaged(item,root)));
    const inbox = join(root,'inbox.json');
    await writeFile(inbox,JSON.stringify({format:'retail-inbox-1',packets:ways}));
    const received = await app.ingestBundle(await readBundle(inbox));
    assert.equal(received.registrySequence,16);
    const scope = {kind:'store',id:'pine',day};
    const city = {kind:'region',id:'city',day};
    const c1 = local(following,'20:00:00');
    const c2 = '2026-12-07T20:00:00+08:00';
    // 首版复盘：只扣与有效核销小票 p1 对应、已核对的部分退款 900
    const first = await app.publishReview({...scope,cutoff:c1});
    const initialCampaign = first.report.campaigns[0];
    assert.equal(initialCampaign.sales,3600);
    assert.equal(initialCampaign.refunds,900);
    assert.equal(initialCampaign.netContribution,2700);
    assert.equal(initialCampaign.status,'closed');
    assert.equal(initialCampaign.evidence[0].refund,'refund-p');
    // 片区复盘与单店贡献、各财务日金额同时对平
    const region = await app.publishReview({...city,cutoff:c1});
    assert.equal(region.report.campaigns[0].netContribution,2700);
    assert.ok(region.report.reconciliation.every(row => row.reconciled));
    const financeDay = region.report.reconciliation.find(row => row.day===following);
    assert.equal(financeDay.finance.refunds,900);
    assert.equal(financeDay.campaignRefunds,900);
    // 跨日第二笔退款（同一张小票 p1 的第二次退款），经真实 packet 收件
    const secondPacket = batch('second-refund','pine','pos',last,[
      refund('refund-p-2',local(last,'11:00:00'),600,'p1'),
    ]);
    const secondFile = join(root,'second.ndjson');
    await writeFile(secondFile,packetText(secondPacket));
    assert.equal((await app.ingest(await decodePacket(secondFile))).inserted,1);
    // 旧截止时刻重发：第二笔在截止之后，不产生第二次扣减，旧版快照仍可读取
    const oldCutoff = await app.publishReview({...scope,cutoff:c1});
    assert.equal(oldCutoff.report.campaigns[0].refunds,900);
    const frozen = await app.readReview(first.id);
    assert.equal(frozen.scope.cutoff,c1);
    assert.equal(frozen.report.campaigns[0].netContribution,2700);
    assert.equal(frozen.report.campaigns[0].evidence.length,1);
    // 更晚截止的新复盘追溯到跨日第二笔
    const later = await app.publishReview({...scope,cutoff:c2});
    const updated = later.report.campaigns[0];
    assert.equal(updated.refunds,1500);
    assert.equal(updated.refundReceipts,2);
    assert.equal(updated.netContribution,2100);
    assert.deepEqual(updated.evidence.map(row => row.refund),['refund-p','refund-p-2']);
    // 重复接收不产生两次扣减
    const duplicate = await app.ingestBundle(await readBundle(inbox));
    assert.ok(duplicate.receipts.every(row => row.duplicate));
    const repeated = await app.publishReview({...scope,cutoff:c2});
    assert.equal(repeated.reused,true);
    assert.equal(repeated.report.campaigns[0].refundReceipts,2);
    // 退款修订：同号事件 r2 把 900 改为 400，证据替换、不重复扣减
    const revisionPacket = batch('refund-fix','pine','pos',following,[
      refund('refund-p',local(following),400,'p1',{revision:2}),
    ]);
    const revisionFile = join(root,'revision.ndjson');
    await writeFile(revisionFile,packetText(revisionPacket));
    assert.equal((await app.ingest(await decodePacket(revisionFile))).corrected,1);
    const revised = await app.publishReview({...scope,cutoff:c2});
    const fixedCampaign = revised.report.campaigns[0];
    assert.equal(fixedCampaign.refunds,1000);
    assert.equal(fixedCampaign.refundReceipts,2);
    assert.equal(fixedCampaign.netContribution,2600);
    assert.equal(fixedCampaign.evidence.find(row => row.refund==='refund-p').revision,2);
    const proof = await app.sourceProof('refund-fix');
    assert.ok(proof.reviews.length>=1);
    assert.deepEqual(proof.currentSource.retained.map(row => row.version),[2]);
    // 财务营业日报原口径不变：退款仍记实际发生日
    const financeFollowing = await app.preview({kind:'store',id:'pine',day:following});
    const financeLast = await app.preview({kind:'store',id:'pine',day:last});
    assert.equal(financeFollowing.observed.trade.refunds,400);
    assert.equal(financeLast.observed.trade.refunds,600);
    // 文本复盘与历史链可读
    assert.match(plainReview(revised),/净贡献 26\.00 元/);
    const history = await app.reviewHistory({...scope,cutoff:c2});
    assert.equal(history.latest,revised.id);
    assert.ok(history.editions.length>=2);
    console.log('售后复盘：部分退款 900、跨日第二笔 600 与退款修订 900→400 均经真实收件入口验证。');
    console.log('两版截止时刻各自留档，旧版净贡献 2700 分可复现；重复接收不重复扣减，财务日口径不变。');
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}

try {
  await scenario();
  await reviewScenario();
} finally {
  await rm(base,{recursive:true,force:true});
}
