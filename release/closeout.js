import {fingerprint} from '../receipts/contract.js';
import {regionView,storeView} from '../daybook/daily.js';

function taskFor(store,item,report) {
  const source = report.inputs.find(row => row.day===item.day && row.source===item.source);
  return {
    store,day:item.day,source:item.source,
    action:source?.sequence ? 'CLOSE_SOURCE' : 'REQUEST_SOURCE',
    intake:source?.sequence ?? null,
    usedBatches:source?.batches ?? [],
  };
}

function businessTask(report,issue) {
  const isCampaign = ['SALES_ALREADY_CLAIMED','NO_SALE_FOR_REDEMPTION'].includes(issue.code);
  const source = isCampaign ? 'marketing' : issue.code==='DUPLICATE_BUCKET' ? 'traffic' : 'pos';
  const batch = report.inputs.find(row => row.source===source && row.day===(issue.day ?? report.day));
  return {
    store:report.store,day:issue.day ?? report.day,source,action:'RECONCILE_EVENT',
    issue:issue.code, reference:issue.event ?? issue.refund ?? issue.zone,
    usedBatches:batch?.batches ?? [],
  };
}

function summary(checks) {
  const grouped = new Map();
  for (const item of checks) {
    const found = grouped.get(item.store) ?? {store:item.store,newFiles:0,awaitingSeal:0,conflicts:0};
    if (item.action==='REQUEST_SOURCE') found.newFiles++;
    else if (item.action==='CLOSE_SOURCE') found.awaitingSeal++;
    else found.conflicts++;
    grouped.set(item.store,found);
  }
  return [...grouped.values()].sort((a,b) => a.store.localeCompare(b.store));
}

export function closeout(definition,state,scope) {
  const {registry} = state;
  const ids = scope.kind==='store' ? [scope.id] :
    [...definition.stores.values()].filter(item => item.region===scope.id).map(item => item.id).sort();
  const official = scope.kind==='store' ? storeView(definition,registry,scope.id,scope.day) :
    regionView(definition,registry,scope.id,scope.day);
  const reports = scope.kind==='store' ? [official] : ids.map(id => storeView(definition,registry,id,scope.day));
  const queue = [];
  const comparison = [];
  for (const report of reports) {
    for (const item of report.reasons.missing) queue.push(taskFor(report.store,item,report));
    for (const item of report.reasons.issues) queue.push(businessTask(report,item));
    if (report.comparison.status==='unavailable') {
      comparison.push({store:report.store,reason:report.comparison.explanation});
    }
  }
  const priorities = {RECONCILE_EVENT:0,CLOSE_SOURCE:1,REQUEST_SOURCE:2};
  queue.sort((a,b) => priorities[a.action]-priorities[b.action] || a.day.localeCompare(b.day) ||
    a.store.localeCompare(b.store) || a.source.localeCompare(b.source));
  return {
    scope,proof:fingerprint({scope,policy:definition.hash,report:official}),
    ready:official.status==='closed',cases:queue,perStore:summary(queue),comparison,
  };
}
