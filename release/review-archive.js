import {fingerprint,requireThat} from '../receipts/contract.js';
import {date,label,time} from '../receipts/contract.js';

export function reviewScope(input) {
  requireThat(['store','region'].includes(input?.kind),'INPUT','复盘范围须为门店或片区');
  const dayValue = date(input.day);
  const cutoff = time(input.cutoff);
  return {kind:input.kind,id:label(input.id,'范围编号'),day:dayValue,cutoff:input.cutoff,cutoffAt:cutoff};
}

// 同一范围、营业日与售后观察截止时刻共享一条版本链；不同截止时刻各自留档，
// 后到的第二笔退款不会改写旧复盘当时看到的截止时间、证据和净贡献。
export function reviewKey(scope) {
  return [scope.kind,scope.id,scope.day,scope.cutoff].join('/');
}

function chainHead(saved,scope) {
  const old = saved.reviewLatest[reviewKey(scope)];
  const edition = old && saved.reviewEditions[old];
  requireThat(!old || edition,'ARCHIVE_INTEGRITY','最新复盘的指针失效');
  return edition || null;
}

export function reviewProof(definition,scope,result) {
  return fingerprint({scope:{kind:scope.kind,id:scope.id,day:scope.day,cutoff:scope.cutoff},
    policy:definition.hash,report:result});
}

export function enterReview(definition,saved,scope,result) {
  const previous = chainHead(saved,scope);
  const proof = reviewProof(definition,scope,result);
  if (previous?.proof===proof) return {state:saved,result:{...previous,reused:true}};
  const number = (previous?.number ?? 0)+1;
  const edition = {id:fingerprint({proof,number,previous:previous?.id ?? null}),number,proof,
    registrySequence:saved.registry.sequence,
    scope:{kind:scope.kind,id:scope.id,day:scope.day,cutoff:scope.cutoff},
    policy:definition.hash,report:result,previous:previous?.id ?? null};
  const state = {...saved,
    reviewEditions:{...saved.reviewEditions,[edition.id]:edition},
    reviewLatest:{...saved.reviewLatest,[reviewKey(scope)]:edition.id}};
  return {state,result:{...edition,reused:false}};
}

export function findReview(saved,id) {
  requireThat(typeof id==='string' && /^[0-9a-f]{64}$/.test(id),'INPUT','复盘版本编号无效');
  const record = saved.reviewEditions[id];
  requireThat(record,'UNKNOWN_REVIEW','没有该版复盘');
  return record;
}

export function reviewHistory(saved,scope) {
  const current = chainHead(saved,scope);
  const editions = [];
  let cursor = current;
  const visited = new Set();
  while (cursor) {
    requireThat(!visited.has(cursor.id),'ARCHIVE_INTEGRITY','复盘历史形成环');
    visited.add(cursor.id);
    const {id,number,registrySequence,previous} = cursor;
    editions.push({id,number,registrySequence,previous});
    const next = previous && saved.reviewEditions[previous];
    requireThat(!previous || next,'ARCHIVE_INTEGRITY','复盘历史记录脱落');
    cursor = next;
  }
  return {scope:{kind:scope.kind,id:scope.id,day:scope.day,cutoff:scope.cutoff},
    latest:current?.id ?? null,editions};
}

// 收集正式复盘中引用过指定来源分区（营业日+来源）的证据，供来源凭证追溯。
export function reviewsTouchingSource(saved,store,day,source) {
  const found = [];
  for (const edition of Object.values(saved.reviewEditions)) {
    const report = edition.report;
    const cells = report.kind==='store' ? report.sources.window.concat(report.sources.refundObservation) :
      report.stores.filter(item => item.store===store)
        .flatMap(item => item.sources.window.concat(item.sources.refundObservation));
    const usedCell = cells.some(cell => cell.day===day && cell.source===source);
    if (!usedCell) continue;
    const evidence = report.kind==='store' ?
      report.campaigns.flatMap(item => item.evidence.map(row => ({campaign:item.campaign,...row}))) :
      report.evidence.filter(row => row.store===store);
    found.push({id:edition.id,scope:edition.scope,number:edition.number,
      included:evidence.some(row => row.day===day),
      refundBatches:[...new Set(evidence.filter(row => row.day===day).map(row => row.batch))].sort()});
  }
  found.sort((a,b) => a.scope.day.localeCompare(b.scope.day) ||
    a.scope.kind.localeCompare(b.scope.kind) || a.scope.id.localeCompare(b.scope.id) || a.number-b.number);
  return found;
}
