import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadDefinition} from '../receipts/contract.js';
import {emptyRegistry,stage,active} from '../receipts/registry.js';
import {tradeLedger,tradingDay} from '../daybook/trade.js';
import {campaignDay,campaignLedger,latestEligibleDay} from '../daybook/attribution.js';
import {compareVisits,rate,visitsOf} from '../daybook/visitors.js';
import {regionView,storeView} from '../daybook/daily.js';
import {closeout} from '../release/closeout.js';
import {batch,day,following,last,local,refund,sale,traffic,touch,initialBatches} from '../scenarios/data.js';

const definition = loadDefinition(JSON.parse(await readFile(new URL('../scenarios/shops.json',import.meta.url))));
const data = (...batches) => batches.reduce((state,input) => stage(definition,state,input).state,emptyRegistry());
const complete = () => [...initialBatches(),batch('last-p','pine','marketing',last)];
const rows = registry => active(registry,'pine').map(item => item.event);

test('退款数据可以先到，配对后按发生日记账并保留原商品与渠道',() => {
  const reversal = batch('r','pine','pos',following,[refund('r1',local(following),300,'sale')]);
  const missing = tradeLedger(rows(data(reversal)));
  assert.equal(missing.refunds.size,0);
  assert.equal(missing.issues[0].code,'UNMATCHED_REFUND');
  const paid = batch('s','pine','pos',day,[sale('sale',local(day,'07:00:00'),1000,{sku:'fruit',channel:'online'})]);
  const ledger = tradeLedger(rows(data(reversal,paid)));
  assert.deepEqual(ledger.issues,[]);
  const orig = tradingDay(ledger,day);
  const next = tradingDay(ledger,following);
  assert.equal(orig.net,1000);
  assert.equal(next.net,-300);
  assert.equal(next.receipts,0);
  assert.equal(next.refundReceipts,1);
  assert.equal(next.channels[0].key,'online');
  assert.equal(next.products[0].key,'fruit');
  assert.equal(next.products[0].refunds,300);
});

test('退款排序按实际时点，不让提前和超额的退款稀释账面',() => {
  const registry = data(batch('paid','pine','pos',day,[
    sale('x',local(day,'09:05:00'),1000),
    refund('early',local(day,'09:02:00'),50,'x'),
    refund('expensive',local(day,'10:00:00'),1200,'x'),
    refund('accepted-one',local(day,'10:30:00'),300,'x'),
    refund('accepted-two',local(day,'10:31:00'),600,'x'),
    refund('over',local(day,'11:00:00'),101,'x'),
  ]));
  const report = tradingDay(tradeLedger(rows(registry)),day);
  assert.equal(report.refunds,900);
  assert.equal(report.net,100);
  assert.equal(report.refundReceipts,2);
  assert.deepEqual(report.unsettled.map(issue => issue.code),[
    'REFUND_BEFORE_SALE','EXCESS_REFUND','EXCESS_REFUND',
  ]);
});

test('退款原小票分区也必须报齐，现日金额暂不可正式使用',() => {
  const registry = data(
    batch('current-traffic','pine','traffic',following),
    batch('current-marketing','pine','marketing',following),
    batch('previous-amount','pine','pos',day,[sale('a',local(day),4000)],false),
    batch('current-amount','pine','pos',following,[refund('z',local(following),800,'a')]),
  );
  const report = storeView(definition,registry,'pine',following);
  assert.equal(report.observed.trade.net,-800);
  assert.equal(report.trade,null);
  assert.deepEqual(report.reasons.missing,[{day,source:'pos'}]);
  const sealed = stage(definition,registry,batch('previous-close','pine','pos',day)).state;
  assert.equal(storeView(definition,sealed,'pine',following).trade.net,-800);
});

test('多人多入口由可比的计数加权；入口桶互相覆盖时要核对',() => {
  const store = definition.stores.get('pine');
  const events = rows(data(batch('arrival','pine','traffic',day,[
    traffic('first',local(day),90,30),
    traffic('side',local(day),10,10,{zone:'side'}),
    traffic('second',local(day,'09:30:00'),60,10),
    traffic('overlap',local(day,'09:30:00'),60,10),
    traffic('late',local(day,'10:00:00'),20,0),
  ])));
  const foot = visitsOf(day,store,events);
  assert.equal(foot.issues.length,1);
  assert.deepEqual(foot.issues[0],{code:'DUPLICATE_BUCKET',zone:'front',
    at:Date.parse(local(day,'09:30:00'))});
  assert.equal(foot.passers,180);
  assert.equal(foot.entries,50);
  assert.equal(foot.entryRate,2778);
  assert.equal(foot.hours[0].entries,50);
  assert.equal(foot.hours[1].label,'10:00');
  assert.equal(foot.zones.find(item => item.zone==='side').entryRate,10000);
  assert.equal(rate(0,0),null);
});

test('客流分解区分途经降低或转化降低，缺比较对象显式未定',() => {
  const yesterday = {passers:100,entries:30,entryRate:3000};
  const fewer = compareVisits(yesterday,{passers:50,entries:20,entryRate:4000});
  const unconverted = compareVisits(yesterday,{passers:110,entries:10,entryRate:909});
  assert.equal(fewer.change.passers,-50);
  assert.match(fewer.explanation,/途经人数减少/);
  assert.equal(unconverted.change.entryRate,-2091);
  assert.match(unconverted.explanation,/入店转化降低/);
  assert.deepEqual(compareVisits(null,yesterday),{status:'unavailable',change:null,explanation:'缺少可用客流分母'});
});

test('营销阶段时间、归因窗与同店有效小票约束',() => {
  const instructions = [
    touch('a-delivery',local(day,'11:00:00'),'delivered','a'),
    touch('a-click',local(day,'11:01:00'),'opened','a'),
    touch('a-claim',local(day,'11:02:00'),'claimed','a'),
    touch('b-delivery',local(day,'10:00:00'),'delivered','b'),
    touch('b-claim',local(day,'10:01:00'),'claimed','b'),
    touch('b-click',local(day,'10:02:00'),'opened','b'),
    touch('c-delivery',local(day,'05:00:00'),'delivered','c'),
    touch('c-click',local(day,'05:01:00'),'opened','c'),
    touch('c-claim',local(day,'05:02:00'),'claimed','c'),
  ];
  const registry = data(
    batch('mark','pine','marketing',day,instructions),
    batch('mark-follow','pine','marketing',following,[
      touch('p-win',local(following,'10:00:00'),'redeemed','a',{sale:'ticket'}),
      touch('past-window',local(following,'10:00:00'),'redeemed','c',{sale:'ticket'}),
    ]),
    batch('purchase','pine','pos',following,[sale('ticket',local(following,'08:00:00'),3400)]),
  );
  const events = rows(registry);
  const [campaign] = campaignDay(definition,campaignLedger(definition,events,tradeLedger(events)),day);
  assert.equal(campaign.through,last);
  assert.equal(campaign.delivered,3);
  assert.equal(campaign.opened,3);
  assert.equal(campaign.claimed,2);
  assert.equal(campaign.redeemed,1);
  assert.equal(campaign.sales,3400);
  assert.equal(campaign.redemptionRate,5000);
  assert.equal(latestEligibleDay({redeemHours:24},day),following);
});

test('同一小票不能给两个转化重复归因，顺序按首次送达保持稳定',() => {
  const touchpoints = [];
  for (const [name,first] of [['winner','07'],['loser','08']]) {
    touchpoints.push(touch(name+'-a',local(day,first+':00:00'),'delivered',name),
      touch(name+'-b',local(day,first+':01:00'),'opened',name),
      touch(name+'-c',local(day,first+':02:00'),'claimed',name),
      touch(name+'-d',local(day,'09:30:00'),'redeemed',name,{sale:'receipt'}));
  }
  const report = storeView(definition,data(
    batch('actual','pine','pos',day,[sale('receipt',local(day,'09:29:00'),700)]),
    batch('touches','pine','marketing',day,touchpoints),
  ),'pine',day);
  assert.equal(report.campaigns[0].redeemed,1);
  assert.equal(report.campaigns[0].sales,700);
  assert.equal(report.campaigns[0].issues[0].event,'loser-d');
  assert.equal(report.campaigns[0].issues[0].code,'SALES_ALREADY_CLAIMED');
  assert.equal(report.status,'provisional');
});

test('片区只对齐来源齐备的数据，空白批次是有效零',() => {
  const initial = data(...complete());
  const city = regionView(definition,initial,'city',day);
  assert.equal(city.status,'closed');
  assert.equal(city.footfall.entries,37);
  assert.equal(city.footfall.entryRate,2313);
  assert.equal(city.trade.gross,8100);
  assert.equal(city.ratios.ticketsPerVisit,811);
  assert.equal(city.campaigns[0].closedStores,2);
  const removed = structuredClone(initial);
  delete removed.partitions['willow/traffic/'+day];
  const pending = regionView(definition,removed,'city',day);
  assert.equal(pending.status,'provisional');
  assert.equal(pending.footfall,null);
  assert.equal(pending.readyStores,1);
  assert.equal(pending.trade.gross,8100);
  const zero = storeView(definition,data(
    batch('z1','ridge','traffic',following),batch('z2','ridge','pos',following),batch('z3','ridge','marketing',following),
  ),'ridge',following);
  assert.equal(zero.status,'closed');
  assert.equal(zero.footfall.passers,0);
  assert.equal(zero.trade.net,0);
  assert.equal(zero.ratios.ticketsPerVisit,null);
});

test('收口按阻塞来源区分未到、未报齐和业务关联待核对',() => {
  const registry = data(
    batch('seen','pine','traffic',day,[traffic('x',local(day),10,7)],false),
    batch('refunds','pine','pos',day,[refund('missing-original',local(day),50,'not-here')]),
  );
  const view = closeout(definition,{registry},{kind:'store',id:'pine',day});
  assert.equal(view.ready,false);
  assert.deepEqual(view.cases.slice(0,2).map(item => item.action),['RECONCILE_EVENT','CLOSE_SOURCE']);
  assert.equal(view.cases[0].reference,'missing-original');
  assert.equal(view.cases[0].usedBatches[0],'refunds');
  assert.ok(view.cases.slice(2).every(item => item.action==='REQUEST_SOURCE'));
  assert.equal(view.perStore[0].conflicts,1);
  assert.equal(view.perStore[0].awaitingSeal,1);
});

test('前一日虽已收齐但入口桶冲突时，当前客流可发布且趋势保持未定',() => {
  const prior = '2026-12-03';
  const registry = data(...complete(),batch('one-more','pine','traffic',prior,[
    traffic('duplicate-prior',local(prior),130,38),
  ]));
  const report = storeView(definition,registry,'pine',day);
  assert.equal(report.status,'closed');
  assert.equal(report.footfall.entries,33);
  assert.equal(report.comparison.change,null);
  assert.equal(report.comparison.status,'unavailable');
  assert.ok(!report.alerts.some(item => item.code==='FOOTFALL_FELL'));
});
