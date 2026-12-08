import {adjacent} from '../receipts/contract.js';
import {rate} from './visitors.js';

const order = ['delivered','opened','claimed','redeemed'];
const hour = 3600000;

function groupContacts(rows,campaign) {
  const groups = new Map();
  for (const row of rows) {
    if (row.source!=='marketing' || row.campaign!==campaign.id) continue;
    const list = groups.get(row.contact) ?? [];
    list.push(row);
    groups.set(row.contact,list);
  }
  return groups;
}

function funnel(rows,start,limit,ledger,claims) {
  let cursor = start;
  let phase = 1;
  let amount = 0;
  const issues = [];
  const redemptions = [];
  for (const row of rows) {
    if (row.at>limit) break;
    if (row===start || row.at<cursor.at || row.type!==order[phase]) continue;
    if (row.type==='redeemed') {
      const sale = ledger.sales.get(row.sale);
      if (!sale || sale.at<cursor.at || sale.at>row.at) {
        issues.push({code:'NO_SALE_FOR_REDEMPTION',event:row.id,day:row.day});
        continue;
      }
      if (claims.has(sale.id)) {
        issues.push({code:'SALES_ALREADY_CLAIMED',event:row.id,day:row.day});
        continue;
      }
      claims.add(sale.id);
      amount = sale.amount;
      redemptions.push({event:row.id,sale:sale.id,amount:sale.amount});
    }
    cursor = row;
    phase++;
  }
  return {phase,amount,issues,redemptions};
}

export function latestEligibleDay(campaign,day) {
  return adjacent(day,Math.ceil(campaign.redeemHours/24));
}

export function campaignLedger(definition, rows, ledger) {
  const views = new Map();
  const candidates = [];
  for (const campaign of definition.campaigns.values()) {
    for (const list of groupContacts(rows,campaign).values()) {
      const delivered = list.find(row => row.type==='delivered');
      if (!delivered) continue;
      candidates.push({campaign,list,delivered});
    }
  }
  candidates.sort((a,b) => a.delivered.at-b.delivered.at ||
    a.campaign.id.localeCompare(b.campaign.id) || a.delivered.id.localeCompare(b.delivered.id));
  const claims = new Set();
  for (const {campaign,list,delivered} of candidates) {
    const key = campaign.id+'/'+delivered.day;
    const state = views.get(key) ??
      {delivered:0,opened:0,claimed:0,redeemed:0,sales:0,issues:[],redemptions:[]};
    state.delivered++;
    const outcome = funnel(list,delivered,delivered.at+campaign.redeemHours*hour,ledger,claims);
    for (let stage=1;stage<outcome.phase;stage++) state[order[stage]]++;
    state.sales+=outcome.amount;
    state.issues.push(...outcome.issues);
    state.redemptions.push(...outcome.redemptions);
    views.set(key,state);
  }
  return views;
}

export function campaignDay(definition, views, day) {
  const output = [];
  for (const campaign of definition.campaigns.values()) {
    if (day<campaign.first || day>campaign.last) continue;
    const key = campaign.id+'/'+day;
    const found = views.get(key) ?? {delivered:0,opened:0,claimed:0,redeemed:0,sales:0,issues:[]};
    const {redemptions,...metrics} = found;
    output.push({campaign:campaign.id,through:latestEligibleDay(campaign,day),...metrics,
      openRate:rate(found.opened,found.delivered),claimRate:rate(found.claimed,found.opened),
      redemptionRate:rate(found.redeemed,found.claimed)});
  }
  return output;
}
