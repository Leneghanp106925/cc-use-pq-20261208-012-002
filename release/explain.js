import {fingerprint,requireThat} from '../receipts/contract.js';

function same(left,right) {
  return fingerprint(left ?? null)===fingerprint(right ?? null);
}

function changes(before,after,keys) {
  const result = [];
  for (const key of keys) {
    const oldValue = before?.[key] ?? null;
    const newValue = after?.[key] ?? null;
    if (!same(oldValue,newValue)) {
      const delta = Number.isFinite(oldValue) && Number.isFinite(newValue) ? newValue-oldValue : null;
      result.push({metric:key,before:oldValue,after:newValue,delta});
    }
  }
  return result;
}

function inputsOf(report) {
  const input = new Map();
  const stores = report.store ? [{store:report.store,inputs:report.inputs}] : report.stores;
  for (const item of stores) {
    for (const row of item.inputs) {
      const key = [item.store,row.day,row.source].join('/');
      input.set(key,{store:item.store,...row});
    }
  }
  return input;
}

function coverageDiff(before,after) {
  const prior = inputsOf(before);
  const next = inputsOf(after);
  const keys = [...new Set([...prior.keys(),...next.keys()])].sort();
  const result = [];
  for (const key of keys) {
    const earlier = prior.get(key);
    const current = next.get(key);
    if (same(earlier,current)) continue;
    const batches = new Set(earlier?.batches ?? []);
    result.push({
      partition:key,oldSequence:earlier?.sequence ?? null,newSequence:current?.sequence ?? null,
      wasClosed:earlier?.closed ?? false,isClosed:current?.closed ?? false,
      delivered:(current?.batches ?? []).filter(batch => !batches.has(batch)),
    });
  }
  return result;
}

function keyedDiff(before,after,key,metrics) {
  const prior = new Map(before.map(row => [row[key],row]));
  const next = new Map(after.map(row => [row[key],row]));
  const identities = [...new Set([...prior.keys(),...next.keys()])].sort();
  const result = [];
  for (const id of identities) {
    const original = prior.get(id);
    const newer = next.get(id);
    const changed = changes(original,newer,metrics);
    if (changed.length || !original || !newer) {
      result.push({identity:id,appeared:!original,removed:!newer,changes:changed});
    }
  }
  return result;
}

export function revisionDiff(oldEdition,newEdition) {
  requireThat(oldEdition.policy===newEdition.policy && same(oldEdition.scope,newEdition.scope) &&
    oldEdition.number<=newEdition.number,'COMPARISON_SCOPE','请按先后比较同一范围的有效日报');
  const before = oldEdition.report;
  const after = newEdition.report;
  const result = {
    scope:oldEdition.scope,from:oldEdition.id,to:newEdition.id,
    olderIntake:oldEdition.registrySequence,newerIntake:newEdition.registrySequence,
    sources:coverageDiff(before,after),
    footfall:changes(before.footfall,after.footfall,['passers','entries','buckets','entryRate']),
    trade:changes(before.trade,after.trade,['gross','refunds','net','receipts','refundReceipts']),
    ratios:changes(before.ratios,after.ratios,['ticketsPerVisit']),
    campaigns:keyedDiff(before.campaigns,after.campaigns,'campaign',
      ['delivered','opened','claimed','redeemed','sales','state','redemptionRate']),
    alerts:keyedDiff(before.alerts ?? [],after.alerts ?? [],'code',['value','threshold','explanation']),
  };
  if (before.trade?.products && after.trade?.products) {
    result.products = keyedDiff(before.trade.products,after.trade.products,'key',['gross','refunds','net','receipts']);
    result.channels = keyedDiff(before.trade.channels,after.trade.channels,'key',['gross','refunds','net','receipts']);
  }
  if (before.footfall?.zones && after.footfall?.zones) {
    result.zones = keyedDiff(before.footfall.zones,after.footfall.zones,'zone',['passers','entries','entryRate']);
  }
  return result;
}

export function pendingSources(current,previous) {
  if (!previous) return [...inputsOf(current).keys()].sort();
  return coverageDiff(previous.report,current).map(item => item.partition);
}
