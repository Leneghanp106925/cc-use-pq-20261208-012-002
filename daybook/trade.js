import {requireThat} from '../receipts/contract.js';

function put(map,key,value) {
  const current = map.get(key) ?? [];
  current.push(value);
  map.set(key,current);
}

export function tradeLedger(rows) {
  const sales = new Map();
  const refunds = new Map();
  for (const row of rows) {
    if (row.source !== 'pos') continue;
    if (row.type === 'sale') sales.set(row.id,row);
    else put(refunds,row.sale,row);
  }
  const good = new Map();
  const issues = [];
  for (const [id,reversals] of refunds) {
    const original = sales.get(id);
    let cumulative = 0;
    for (const item of reversals) {
      if (!original) {
        issues.push({code:'UNMATCHED_REFUND',day:item.day,refund:item.id,sale:id});
      } else if (original.at>item.at) {
        issues.push({code:'REFUND_BEFORE_SALE',day:item.day,refund:item.id,sale:id});
      } else if (cumulative+item.amount>original.amount) {
        issues.push({code:'EXCESS_REFUND',day:item.day,refund:item.id,sale:id});
      } else {
        cumulative += item.amount;
        good.set(item.id,item);
      }
    }
  }
  return {sales,refunds:good,issues};
}

function groupFor(groups,key) {
  if (!groups.has(key)) groups.set(key,{key,gross:0,refunds:0,net:0,receipts:0,refundReceipts:0});
  return groups.get(key);
}

function balance(values, amount, refund=false) {
  if (refund) {
    values.refunds += amount;
    values.refundReceipts++;
  } else {
    values.gross += amount;
    values.receipts++;
  }
  values.net = values.gross-values.refunds;
  requireThat(Number.isSafeInteger(values.net),'OVERFLOW','交易净额超过可精确表示的范围');
}

export function tradingDay(ledger,day) {
  const total = {gross:0,refunds:0,net:0,receipts:0,refundReceipts:0};
  const byChannel = new Map();
  const bySku = new Map();
  for (const event of ledger.sales.values()) {
    if (event.day !== day) continue;
    for (const group of [total,groupFor(byChannel,event.channel),groupFor(bySku,event.sku)]) {
      balance(group,event.amount);
    }
  }
  for (const event of ledger.refunds.values()) {
    if (event.day !== day) continue;
    const original = ledger.sales.get(event.sale);
    for (const group of [total,groupFor(byChannel,original.channel),groupFor(bySku,original.sku)]) {
      balance(group,event.amount,true);
    }
  }
  const sorted = map => [...map.values()].sort((a,b) => a.key.localeCompare(b.key));
  return {
    ...total, channels:sorted(byChannel), products:sorted(bySku),
    unsettled:ledger.issues.filter(issue => issue.day===day),
  };
}
