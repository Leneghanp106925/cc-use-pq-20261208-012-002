import {label,requireThat} from '../receipts/contract.js';
import {reviewsTouchingSource} from './review-archive.js';

function related(report,store,day,source) {
  const owner = report.store===store ? report : report.stores?.find(item => item.store===store);
  return owner?.inputs.find(item => item.day===day && item.source===source) ?? null;
}

function reportState(receipt,edition,scope,store,day,source) {
  if (edition.registrySequence<receipt.sequence) return null;
  const record = related(edition.report,store,day,source);
  if (!record) return null;
  return {
    id:edition.id,scope:edition.scope,number:edition.number,
    sourceSequence:record.sequence,closed:record.closed,
    included:record.batches.includes(receipt.batch),current:scope.includes(edition.id),
  };
}

export function sourcesForBatch(saved,id) {
  const key = label(id,'批次号');
  const known = Object.hasOwn(saved.registry.batches,key);
  requireThat(known,'UNKNOWN_BATCH','没有该收件批次');
  const receipt = saved.registry.batches[key];
  const [store,source,day] = receipt.partition.split('/');
  const sourceState = saved.registry.partitions[receipt.partition];
  const activeEditions = Object.values(saved.latest);
  const published = [];
  for (const edition of Object.values(saved.editions)) {
    const state = reportState(receipt,edition,activeEditions,store,day,source);
    if (state && state.included) published.push(state);
  }
  published.sort((a,b) => a.scope.day.localeCompare(b.scope.day) ||
    a.scope.kind.localeCompare(b.scope.kind) || a.scope.id.localeCompare(b.scope.id) || a.number-b.number);
  const retained = [];
  for (const current of Object.values(saved.registry.events)) {
    if (current.batch!==key) continue;
    retained.push({
      id:current.event.id,version:current.event.revision,type:current.event.type,
      active:current.event.type!=='void',
    });
  }
  retained.sort((a,b) => a.id.localeCompare(b.id));
  const changes = receipt.inserted+receipt.corrected;
  const promoted = sourceState?.batches.includes(key) ?? false;
  const reviews = reviewsTouchingSource(saved,store,day,source);
  return {
    receipt,currentSource:{
      store,source,day,sequence:sourceState?.sequence ?? null,
      closed:sourceState?.closed ?? false,
      registeredUpdate:promoted,retained,
      replaced:changes-retained.length,
    },
    published,publishedCount:published.length,
    reviews,reviewCount:reviews.length,
  };
}
