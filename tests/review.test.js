import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadDefinition} from '../receipts/contract.js';
import {daybook} from '../release/service.js';
import {storeReview,regionReview} from '../daybook/review.js';
import {emptyRegistry,stage} from '../receipts/registry.js';
import {batch,day,following,last,local,refund,sale,initialBatches} from '../scenarios/data.js';

const raw = JSON.parse(await readFile(new URL('../scenarios/shops.json',import.meta.url)));
const definition = loadDefinition(raw);
const data = (...batches) => batches.reduce((state,input) => stage(definition,state,input).state,emptyRegistry());
const sealedDataset = () => [...initialBatches(),batch('last-close','pine','marketing',last),
  batch('post-close','pine','pos','2026-12-07'),
  batch('post-close-w','willow','pos','2026-12-07')];
const c1 = '2026-12-05T20:00:00+08:00';
const c2 = '2026-12-07T20:00:00+08:00';

async function workspace(t) {
  const path = await mkdtemp(join(tmpdir(),'campaign-review-'));
  t.after(() => rm(path,{recursive:true,force:true}));
  return path;
}

test('售后复盘只扣有效核销小票上已核对的部分退款，财务日口径保持原样',async t => {
  const registry = data(...sealedDataset());
  const review = storeReview(definition,registry,'pine',day,c1);
  assert.equal(review.status,'closed');
  const campaign = review.campaigns[0];
  assert.equal(campaign.campaign,'winter');
  assert.equal(campaign.sales,3600);
  assert.equal(campaign.redeemed,1);
  assert.equal(campaign.refunds,900);
  assert.equal(campaign.refundReceipts,1);
  assert.equal(campaign.netContribution,2700);
  assert.equal(campaign.evidence[0].refund,'refund-p');
  assert.equal(campaign.evidence[0].status,'verified');
  assert.equal(campaign.evidence[0].batch,'late-p1');
  const byDay = Object.fromEntries(review.reconciliation.map(row => [row.day,row]));
  assert.equal(byDay[day].campaignRefunds,0);
  assert.equal(byDay[following].campaignRefunds,900);
  assert.equal(byDay[following].finance.refunds,900);
  assert.equal(byDay[following].finance.net,-900);
  assert.ok(review.reconciliation.every(row => row.reconciled));
  // 观察截止时刻早于退款发生时刻时不得扣减，旧版净贡献仍可复现
  const before = storeReview(definition,registry,'pine',day,local(following,'08:59:00'));
  assert.equal(before.campaigns[0].refunds,0);
  assert.equal(before.campaigns[0].netContribution,3600);
  assert.deepEqual(before.campaigns[0].evidence,[]);
});

test('跨日第二笔退款在更晚的复盘里才扣，相同截止时刻的旧复盘证据与净贡献不变',async t => {
  const path = await workspace(t);
  const app = daybook(path,definition);
  await app.ingestBundle(sealedDataset());
  const scope = {kind:'store',id:'pine',day};
  const first = await app.publishReview({...scope,cutoff:c1});
  assert.equal(first.report.campaigns[0].netContribution,2700);
  await app.ingest(batch('second-refund','pine','pos',last,[
    refund('refund-p-2',local(last,'11:00:00'),600,'p1'),
  ]));
  // 用旧截止时刻重发：第二笔退款在截止之后，不产生第二次扣减；来源分区变化只更新证据链
  const republished = await app.publishReview({...scope,cutoff:c1});
  assert.equal(republished.report.campaigns[0].netContribution,2700);
  assert.equal(republished.report.campaigns[0].refunds,900);
  assert.equal(republished.report.campaigns[0].evidence.length,1);
  const reread = await app.readReview(first.id);
  assert.equal(reread.scope.cutoff,c1);
  assert.equal(reread.report.campaigns[0].evidence.length,1);
  assert.equal(reread.report.campaigns[0].netContribution,2700);
  // 更晚的新复盘才追溯到跨日第二笔
  const later = await app.publishReview({...scope,cutoff:c2});
  assert.equal(later.reused,false);
  assert.equal(later.previous,null);
  const updated = later.report.campaigns[0];
  assert.equal(updated.refunds,1500);
  assert.equal(updated.refundReceipts,2);
  assert.equal(updated.netContribution,2100);
  assert.deepEqual(updated.evidence.map(row => row.refund),['refund-p','refund-p-2']);
  const history = await app.reviewHistory({...scope,cutoff:c2});
  assert.deepEqual(history.editions.map(row => row.number),[1]);
  const oldHistory = await app.reviewHistory({...scope,cutoff:c1});
  // 旧截止时刻链保留首版快照与来源变化后的新版，首版仍可按编号读取
  assert.deepEqual(oldHistory.editions.map(row => row.number),[2,1]);
  assert.ok(oldHistory.editions.some(row => row.id===first.id));
  const frozen = await app.readReview(first.id);
  assert.equal(frozen.report.campaigns[0].netContribution,2700);
  const row = later.report.reconciliation.find(item => item.day===last);
  assert.equal(row.finance.refunds,600);
  assert.equal(row.campaignRefunds,600);
  assert.equal(row.otherRefunds,0);
});

test('退款修订替换证据而不重复扣减，超额退款标示待核对并不计入净贡献',async t => {
  const path = await workspace(t);
  const app = daybook(path,definition);
  await app.ingestBundle(sealedDataset());
  const scope = {kind:'store',id:'pine',day};
  const before = await app.publishReview({...scope,cutoff:c1});
  assert.equal(before.report.campaigns[0].refunds,900);
  // 同号事件递增 revision 更正金额：900 → 400，只有一笔扣减
  await app.ingest(batch('refund-fix','pine','pos',following,[
    refund('refund-p',local(following),400,'p1',{revision:2}),
  ]));
  const revised = await app.publishReview({...scope,cutoff:c1});
  assert.equal(revised.number,2);
  const campaign = revised.report.campaigns[0];
  assert.equal(campaign.refunds,400);
  assert.equal(campaign.refundReceipts,1);
  assert.equal(campaign.netContribution,3200);
  assert.equal(campaign.evidence[0].revision,2);
  assert.equal(campaign.evidence[0].batch,'refund-fix');
  // 再来一笔 3300，累计超过原小票 3600（400+3300）：超额待核对
  await app.ingest(batch('refund-over','pine','pos',last,[
    refund('refund-p-3',local(last,'15:00:00'),3300,'p1'),
  ]));
  const guarded = await app.review({...scope,cutoff:c2});
  const item = guarded.campaigns[0];
  assert.equal(item.status,'provisional');
  assert.equal(item.refunds,400);
  assert.equal(item.pendingRefundAmount,3300);
  assert.equal(item.netContribution,3200);
  const excess = item.evidence.find(row => row.refund==='refund-p-3');
  assert.equal(excess.status,'pending');
  assert.equal(excess.issue,'EXCESS_REFUND');
  assert.ok(item.pending.some(row => row.code==='REFUND_UNVERIFIED' && row.refund==='refund-p-3'));
});

test('重复接收同一批次不会产生两次扣减',async t => {
  const path = await workspace(t);
  const app = daybook(path,definition);
  await app.ingestBundle(sealedDataset());
  const again = await app.ingestBundle(sealedDataset());
  assert.ok(again.receipts.every(row => row.duplicate));
  const scope = {kind:'store',id:'pine',day};
  const review = await app.review({...scope,cutoff:c1});
  assert.equal(review.campaigns[0].refundReceipts,1);
  assert.equal(review.campaigns[0].refunds,900);
  const published = await app.publishReview({...scope,cutoff:c1});
  const repeat = await app.publishReview({...scope,cutoff:c1});
  assert.equal(repeat.reused,true);
  assert.equal(repeat.id,published.id);
});

test('必要来源未报齐时复盘标示待核对，补齐后闭合',async t => {
  // 去掉 last 的 POS 封账批次，售后观察期来源不完整
  const incomplete = sealedDataset().filter(row => row.batch!=='late-p2');
  const registry = data(...incomplete);
  const review = storeReview(definition,registry,'pine',day,c2);
  assert.equal(review.status,'provisional');
  assert.ok(review.sources.missing.some(row => row.day===last && row.source==='pos'));
  assert.ok(review.campaigns[0].pending.some(row => row.code==='SOURCE_NOT_SEALED' &&
    row.scope==='after-sales-window'));
  const sealed = stage(definition,registry,batch('late-p2','pine','pos',last)).state;
  const complete = stage(definition,sealed,batch('post-close-2','pine','pos','2026-12-07')).state;
  assert.equal(storeReview(definition,complete,'pine',day,c2).status,'closed');
  // 核销窗口来源未报齐同样待核对
  const openWindow = data(...initialBatches());
  const windowReview = storeReview(definition,openWindow,'pine',day,c1);
  assert.equal(windowReview.status,'provisional');
  assert.ok(windowReview.campaigns[0].pending.some(row =>
    row.code==='SOURCE_NOT_SEALED' && row.scope==='redemption-window'));
});

test('未匹配原小票的退款不扣活动净贡献，财务侧保留为待核对异常而不混入活动证据',() => {
  const registry = data(...sealedDataset(),batch('lonely','pine','pos',last,[
    refund('ghost',local(last,'16:00:00'),100,'missing-ticket'),
  ]));
  const review = storeReview(definition,registry,'pine',day,c2);
  const campaign = review.campaigns[0];
  assert.equal(campaign.refunds,900);
  assert.equal(campaign.evidence.find(row => row.refund==='ghost'),undefined);
  // 未匹配退款不属于任何核销小票：活动不扣，财务日原口径也不并入已核对退款，而是留在待核对异常
  const finance = review.reconciliation.find(row => row.day===last);
  assert.equal(finance.finance.refunds,0);
  assert.equal(finance.campaignRefunds,0);
  assert.equal(finance.otherRefunds,0);
  assert.ok(finance.reconciled);
});

test('片区复盘聚合单店贡献并与各财务日金额同时对平',() => {
  const registry = data(...sealedDataset());
  const region = regionReview(definition,registry,'city',day,c1);
  assert.equal(region.status,'closed');
  assert.equal(region.campaigns[0].sales,3600);
  assert.equal(region.campaigns[0].refunds,900);
  assert.equal(region.campaigns[0].netContribution,2700);
  assert.equal(region.campaigns[0].state,'closed');
  const target = region.reconciliation.find(row => row.day===following);
  assert.equal(target.finance.refunds,900);
  assert.equal(target.campaignRefunds,900);
  assert.equal(target.otherRefunds,0);
  assert.ok(region.reconciliation.every(row => row.reconciled));
  assert.deepEqual(region.evidence.map(row => row.refund),['refund-p']);
  assert.throws(() => regionReview(definition,registry,'nowhere',day,c1),{code:'UNKNOWN_REGION'});
});

test('来源凭证能追溯退款批次影响了哪些正式复盘',async t => {
  const path = await workspace(t);
  const app = daybook(path,definition);
  await app.ingestBundle(sealedDataset());
  await app.publishReview({kind:'store',id:'pine',day,cutoff:c1});
  await app.publishReview({kind:'region',id:'city',day,cutoff:c1});
  const proof = await app.sourceProof('late-p1');
  assert.ok(proof.reviews.length>=2);
  const storeLink = proof.reviews.find(row => row.scope.kind==='store');
  assert.deepEqual(storeLink.refundBatches,['late-p1']);
  assert.equal(storeLink.included,true);
  const regionLink = proof.reviews.find(row => row.scope.kind==='region');
  assert.equal(regionLink.included,true);
});

test('退款被撤销后不再扣减活动净贡献，撤销本身可经批次追溯',async t => {
  const path = await workspace(t);
  const app = daybook(path,definition);
  await app.ingestBundle(sealedDataset());
  const scope = {kind:'store',id:'pine',day};
  const first = await app.publishReview({...scope,cutoff:c1});
  assert.equal(first.report.campaigns[0].refunds,900);
  await app.ingest(batch('refund-void','pine','pos',following,[
    {type:'void',id:'refund-p',at:local(following,'18:00:00'),revision:2},
  ]));
  const afterVoid = await app.review({...scope,cutoff:c1});
  const campaign = afterVoid.campaigns[0];
  assert.equal(campaign.refunds,0);
  assert.equal(campaign.refundReceipts,0);
  assert.equal(campaign.netContribution,3600);
  assert.deepEqual(campaign.evidence,[]);
  const proof = await app.sourceProof('refund-void');
  assert.deepEqual(proof.currentSource.retained.map(row => row.id),['refund-p']);
  assert.equal(proof.currentSource.retained[0].active,false);
  assert.equal(proof.currentSource.replaced,0);
});

test('片区内任一门店有待核对来源时，片区复盘为 provisional 并保留门店明细',() => {
  const incomplete = sealedDataset().filter(row => row.batch!=='post-close');
  const registry = data(...incomplete);
  const region = regionReview(definition,registry,'city',day,c2);
  assert.equal(region.status,'provisional');
  const pine = region.stores.find(row => row.store==='pine');
  assert.equal(pine.status,'provisional');
  assert.ok(pine.sources.missing.some(row => row.day==='2026-12-07' && row.source==='pos'));
  const willow = region.stores.find(row => row.store==='willow');
  assert.equal(willow.status,'closed');
  // 补齐 pine 后整区闭合
  const allSealed = stage(definition,registry,batch('post-close','pine','pos','2026-12-07')).state;
  assert.equal(regionReview(definition,allSealed,'city',day,c2).status,'closed');
});

test('复盘发布不改变财务营业日报，原口径版本仍可独立读取',async t => {
  const path = await workspace(t);
  const app = daybook(path,definition);
  await app.ingestBundle(sealedDataset());
  const daily = await app.publish({kind:'store',id:'pine',day});
  await app.ingest(batch('second-refund','pine','pos',last,[
    refund('refund-p-2',local(last,'11:00:00'),600,'p1'),
  ]));
  await app.publishReview({kind:'store',id:'pine',day,cutoff:c2});
  const oldDaily = await app.read(daily.id);
  assert.equal(oldDaily.report.trade.gross,6500);
  assert.equal(oldDaily.report.campaigns[0].sales,3600);
  assert.ok(!('netContribution' in oldDaily.report.campaigns[0]));
  const financeNext = oldDaily.report.trade;
  assert.equal(financeNext.refunds,0);
  const followingReport = await app.preview({kind:'store',id:'pine',day:following});
  assert.equal(followingReport.observed.trade.refunds,900);
});
