import {adjacent,date,requireThat} from '../receipts/contract.js';
import {active,coverage} from '../receipts/registry.js';
import {campaignDay,campaignLedger} from './attribution.js';
import {tradeLedger,tradingDay} from './trade.js';
import {compareVisits,rate,visitsOf} from './visitors.js';

function closed(cells) {
  return cells.every(item => item.closed);
}

function dateSpan(first,last) {
  const range = [];
  for (let day=first;day<=last;day=adjacent(day,1)) range.push(day);
  return range;
}

function contributingRows(registry,store) {
  return active(registry,store).map(item => item.event);
}

function incomplete(cells) {
  return cells.filter(cell => !cell.closed).map(({day,source}) => ({day,source}));
}

function alerts(traffic,trade,comparison) {
  const notices = [];
  if (traffic && traffic.passers && traffic.entryRate!==null && traffic.entryRate<2500) {
    notices.push({code:'LOW_ENTRY_RATE',value:traffic.entryRate,threshold:2500,
      explanation:'经过入口的客流较多，入店率低于四分之一'});
  }
  if (trade && trade.gross && rate(trade.refunds,trade.gross)>2000) {
    notices.push({code:'HIGH_REFUND_SHARE',value:rate(trade.refunds,trade.gross),threshold:2000,
      explanation:'本营业日实际退款较多，退款可来自往日小票'});
  }
  if (comparison.change?.entries<0) {
    notices.push({code:'FOOTFALL_FELL',value:comparison.change.entries,
      explanation:comparison.explanation});
  }
  return notices;
}

export function storeView(definition,registry,storeId,day) {
  date(day);
  const store = definition.stores.get(storeId);
  requireThat(store,'UNKNOWN_STORE','未登记的门店');
  const rows = contributingRows(registry,storeId);
  const trade = tradeLedger(rows);
  const trades = tradingDay(trade,day);
  const visits = visitsOf(day,store,rows);
  const latest = campaignDay(definition,campaignLedger(definition,rows,trade),day);
  const core = coverage(registry,storeId,[day],['pos','traffic']);
  const marketingDay = coverage(registry,storeId,[day],['marketing']);
  const originalDays = [...new Set([...trade.refunds.values()].filter(row => row.day===day)
    .map(row => trade.sales.get(row.sale).day).filter(origin => origin!==day))].sort();
  const linked = coverage(registry,storeId,originalDays,['pos']);
  const previousDay = adjacent(day,-1);
  const previous = coverage(registry,storeId,[previousDay],['traffic']);
  const used = new Map([...core,...marketingDay,...previous,...linked].map(cell => [cell.day+'/'+cell.source,cell]));
  const missing = [...incomplete([...core,...marketingDay,...linked])];
  const issues = [...visits.issues,...trades.unsettled];
  for (const item of latest) {
    const cells = coverage(registry,storeId,dateSpan(day,item.through),['pos','marketing']);
    for (const cell of cells) used.set(cell.day+'/'+cell.source,cell);
    item.state = closed(cells) && !item.issues.length ? 'closed' : 'provisional';
    missing.push(...incomplete(cells));
    issues.push(...item.issues);
  }
  const readyTraffic = core.some(cell => cell.source==='traffic' && cell.closed) && !visits.issues.length;
  const readyTrade = core.some(cell => cell.source==='pos' && cell.closed) && !trades.unsettled.length && closed(linked);
  const oldVisits = closed(previous) && readyTraffic ? visitsOf(previousDay,store,rows) : null;
  const comparable = oldVisits && oldVisits.issues.length===0 ? oldVisits : null;
  const compare = compareVisits(comparable,readyTraffic ? visits : null);
  const diagnostics = [...new Map(missing.map(item => [item.day+'/'+item.source,item])).values()];
  const reasons = {missing:diagnostics, issues};
  return {
    store:storeId,region:store.region,day,status:diagnostics.length || issues.length ? 'provisional':'closed',
    footfall:readyTraffic ? visits : null, trade:readyTrade ? trades : null, campaigns:latest,
    observed:{footfall:visits,trade:trades},
    ratios:{ticketsPerVisit:readyTraffic && readyTrade ? rate(trades.receipts,visits.entries) : null},
    comparison:compare,alerts:alerts(readyTraffic ? visits : null,readyTrade ? trades : null,compare),
    reasons, inputs:[...used.values()].sort((a,b) => a.day.localeCompare(b.day) || a.source.localeCompare(b.source)),
  };
}

function regionalCampaigns(reports) {
  const byId = new Map();
  for (const report of reports) {
    for (const item of report.campaigns) {
      const aggregate = byId.get(item.campaign) ?? {
        campaign:item.campaign,through:item.through,delivered:0,opened:0,claimed:0,redeemed:0,sales:0,
        closedStores:0,
      };
      for (const k of ['delivered','opened','claimed','redeemed','sales']) aggregate[k]+=item[k];
      aggregate.closedStores+=Number(item.state==='closed');
      byId.set(item.campaign,aggregate);
    }
  }
  return [...byId.values()].map(total => ({
    ...total, openRate:rate(total.opened,total.delivered),
    redemptionRate:rate(total.redeemed,total.claimed),
    state:total.closedStores===reports.length ? 'closed':'provisional',
  }));
}

function combine(reports,kind,fields) {
  if (reports.some(report => !report[kind])) return null;
  return Object.fromEntries(fields.map(field => [field,reports.reduce((sum,report) => sum+report[kind][field],0)]));
}

export function regionView(definition, registry, region, day) {
  const stores = [...definition.stores.values()].filter(store => store.region===region);
  requireThat(stores.length>0,'UNKNOWN_REGION','未登记的片区');
  const reports = stores.map(store => storeView(definition,registry,store.id,day))
    .sort((a,b) => a.store.localeCompare(b.store));
  const footfall = combine(reports,'footfall',['passers','entries','buckets']);
  const trade = combine(reports,'trade',['gross','refunds','net','receipts','refundReceipts']);
  const campaigns = regionalCampaigns(reports);
  const ready = reports.filter(report => report.status==='closed').length;
  return {
    region,day,status:ready===reports.length ? 'closed':'provisional',
    footfall:footfall ? {...footfall,entryRate:rate(footfall.entries,footfall.passers)} : null,
    trade,campaigns,
    ratios:{ticketsPerVisit:footfall && trade ? rate(trade.receipts,footfall.entries) : null},
    readyStores:ready,totalStores:reports.length,
    stores:reports.map(report => ({store:report.store,status:report.status,alertCount:report.alerts.length,
      reasons:report.reasons, inputs:report.inputs})),
  };
}
