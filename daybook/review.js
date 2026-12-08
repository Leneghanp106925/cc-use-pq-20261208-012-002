import {adjacent,dayAt,requireThat,time} from '../receipts/contract.js';
import {eventKey} from '../receipts/decode.js';
import {active,coverage} from '../receipts/registry.js';
import {campaignLedger,latestEligibleDay} from './attribution.js';
import {tradeLedger,tradingDay} from './trade.js';

function span(first,last) {
  const days = [];
  for (let day=first;day<=last;day=adjacent(day,1)) days.push(day);
  return days;
}

function dedupeMissing(cells) {
  const seen = new Map();
  for (const cell of cells) {
    if (cell.closed) continue;
    seen.set(cell.day+'/'+cell.source,{day:cell.day,source:cell.source});
  }
  return [...seen.values()].sort((a,b) => a.day.localeCompare(b.day) || a.source.localeCompare(b.source));
}

// 售后观察复盘：仅扣减与有效核销小票对应、且已通过核对的退款；
// 财务营业日报仍按退款实际发生日的原口径记账，本模块只读不改。
export function storeReview(definition,registry,storeId,day,cutoffText) {
  const cutoffAt = time(cutoffText);
  const store = definition.stores.get(storeId);
  requireThat(store,'UNKNOWN_STORE','未登记的门店');
  const cutoffDay = dayAt(cutoffAt,store.cutover);
  requireThat(cutoffDay>=day,'INPUT','售后观察截止时刻不能早于复盘营业日');
  const entries = active(registry,storeId);
  const rows = entries.map(({event}) => event);
  const ledger = tradeLedger(rows);
  const views = campaignLedger(definition,rows,ledger);
  const batchOf = new Map(entries.map(({event,batch}) => [eventKey(event),batch]));
  const issueOf = new Map(ledger.issues.map(issue => [issue.refund,issue.code]));
  const refundRows = rows.filter(event => event.source==='pos' && event.type==='refund')
    .sort((a,b) => a.at-b.at || a.id.localeCompare(b.id));

  const windowCells = [];
  const observationCells = coverage(registry,storeId,span(day,cutoffDay),['pos']);
  const campaigns = [];
  for (const campaign of definition.campaigns.values()) {
    if (day<campaign.first || day>campaign.last) continue;
    const through = latestEligibleDay(campaign,day);
    const cells = coverage(registry,storeId,span(day,through),['pos','marketing']);
    windowCells.push(...cells);
    const state = views.get(campaign.id+'/'+day) ?? {redemptions:[],issues:[]};
    const receipts = state.redemptions ?? [];
    const claimedSales = new Set(receipts.map(row => row.sale));
    const pending = [];
    // 售后观察截止时刻可以早于核销窗口结束；只要窗口内已收来源报齐，复盘即可闭合。
    for (const cell of cells) {
      if (!cell.closed) {
        pending.push({code:'SOURCE_NOT_SEALED',day:cell.day,source:cell.source,scope:'redemption-window',
          explanation:'核销窗口内的必要来源未报齐，售后净额待核对'});
      }
    }
    for (const issue of state.issues ?? []) {
      pending.push({code:'CAMPAIGN_ISSUE',issue:issue.code,event:issue.event,day:issue.day,
        explanation:'活动漏斗存在待核对的核销异常'});
    }
    const evidence = [];
    let refunds = 0;
    let refundReceipts = 0;
    let pendingRefundAmount = 0;
    for (const event of refundRows) {
      if (!claimedSales.has(event.sale) || event.at>cutoffAt) continue;
      const issue = issueOf.get(event.id);
      const record = {
        refund:event.id,revision:event.revision,sale:event.sale,amount:event.amount,
        day:event.day,at:new Date(event.at).toISOString(),batch:batchOf.get(eventKey(event)),
        status:issue ? 'pending' : 'verified',issue:issue ?? null,
      };
      evidence.push(record);
      if (issue) {
        pendingRefundAmount += event.amount;
        pending.push({code:'REFUND_UNVERIFIED',refund:event.id,sale:event.sale,amount:event.amount,
          issue,day:event.day,explanation:issue==='EXCESS_REFUND' ? '退款超过原小票金额，超额部分待核对' :
            '该退款未通过交易核对，暂不扣减活动净贡献'});
      } else {
        refunds += event.amount;
        refundReceipts++;
      }
    }
    const sales = receipts.reduce((sum,row) => sum+row.amount,0);
    campaigns.push({
      campaign:campaign.id,through,cutoffDay,
      delivered:state.delivered ?? 0,opened:state.opened ?? 0,claimed:state.claimed ?? 0,
      redeemed:receipts.length,sales,refunds,refundReceipts,
      netContribution:sales-refunds,pendingRefundAmount,
      redeemedReceipts:receipts.map(({event,sale,amount}) => ({event,sale,amount})),
      evidence,
      status:pending.length ? 'provisional' : 'closed',pending,
    });
  }
  for (const cell of observationCells) {
    if (!cell.closed) {
      for (const item of campaigns) {
        item.pending.push({code:'SOURCE_NOT_SEALED',day:cell.day,source:cell.source,scope:'after-sales-window',
          explanation:'售后观察期内的 POS 来源未报齐，截止时刻后的退款无法排除'});
        item.status = 'provisional';
      }
    }
  }
  const missingSources = dedupeMissing([...windowCells,...observationCells]);
  const reconciliation = span(day,cutoffDay).map(current => {
    const finance = tradingDay(ledger,current);
    const dayEvidence = campaigns.flatMap(item => item.evidence)
      .filter(row => row.day===current);
    const campaignRefunds = dayEvidence.filter(row => row.status==='verified')
      .reduce((sum,row) => sum+row.amount,0);
    const campaignPendingRefunds = dayEvidence.filter(row => row.status==='pending')
      .reduce((sum,row) => sum+row.amount,0);
    const otherRefunds = finance.refunds-campaignRefunds;
    // 财务日已核对退款必须能拆成「活动核销小票承担」与「其他小票」两部分且不为负；
    // 待核对退款（超额/未匹配）不在财务已核对退款内，金额单独列示。
    const reconciled = otherRefunds>=0 && campaignRefunds+otherRefunds===finance.refunds;
    return {
      day:current,
      finance:{gross:finance.gross,refunds:finance.refunds,net:finance.net,
        receipts:finance.receipts,refundReceipts:finance.refundReceipts},
      campaignRefunds,campaignPendingRefunds,otherRefunds,reconciled,
    };
  });
  return {
    kind:'store',store:storeId,region:store.region,day,
    cutoff:{at:cutoffText,day:cutoffDay},
    status:campaigns.length===0 || campaigns.some(item => item.status==='provisional') ? 'provisional':'closed',
    campaigns,
    sources:{
      window:windowCells.map(({day,source,closed,sequence,batches}) => ({day,source,closed,sequence,batches})),
      refundObservation:observationCells.map(({day,source,closed,sequence,batches}) =>
        ({day,source,closed,sequence,batches})),
      missing:missingSources,
    },
    reconciliation,
  };
}

function combineReconciliation(stores) {
  const byDay = new Map();
  for (const report of stores) {
    for (const row of report.reconciliation) {
      const total = byDay.get(row.day) ?? {day:row.day,
        finance:{gross:0,refunds:0,net:0,receipts:0,refundReceipts:0},
        campaignRefunds:0,campaignPendingRefunds:0,otherRefunds:0,reconciled:true};
      for (const key of Object.keys(total.finance)) total.finance[key]+=row.finance[key];
      total.campaignRefunds+=row.campaignRefunds;
      total.campaignPendingRefunds+=row.campaignPendingRefunds;
      total.otherRefunds+=row.otherRefunds;
      total.reconciled = total.reconciled && row.reconciled;
      byDay.set(row.day,total);
    }
  }
  return [...byDay.values()].sort((a,b) => a.day.localeCompare(b.day));
}

export function regionReview(definition,registry,regionId,day,cutoffText) {
  const stores = [...definition.stores.values()].filter(store => store.region===regionId);
  requireThat(stores.length>0,'UNKNOWN_REGION','未登记的片区');
  const reports = stores.map(store => storeReview(definition,registry,store.id,day,cutoffText))
    .sort((a,b) => a.store.localeCompare(b.store));
  const byCampaign = new Map();
  for (const report of reports) {
    for (const item of report.campaigns) {
      const total = byCampaign.get(item.campaign) ?? {
        campaign:item.campaign,through:item.through,redeemed:0,sales:0,refunds:0,refundReceipts:0,
        netContribution:0,pendingRefundAmount:0,closedStores:0,
      };
      for (const key of ['redeemed','sales','refunds','refundReceipts','netContribution','pendingRefundAmount']) {
        total[key]+=item[key];
      }
      total.closedStores+=Number(item.status==='closed');
      byCampaign.set(item.campaign,total);
    }
  }
  const campaigns = [...byCampaign.values()].map(total => ({
    ...total,state:total.closedStores===reports.length ? 'closed':'provisional',
  })).sort((a,b) => a.campaign.localeCompare(b.campaign));
  const evidence = reports.flatMap(report => report.campaigns.flatMap(item =>
    item.evidence.map(row => ({store:report.store,campaign:item.campaign,...row}))));
  return {
    kind:'region',region:regionId,day,
    cutoff:{at:cutoffText,byStore:reports.map(report => ({store:report.store,day:report.cutoff.day}))},
    status:reports.some(report => report.status==='provisional') ? 'provisional':'closed',
    stores:reports.map(report => ({store:report.store,region:report.region,status:report.status,
      cutoffDay:report.cutoff.day,sources:report.sources})),
    campaigns,evidence,
    reconciliation:combineReconciliation(reports),
  };
}
