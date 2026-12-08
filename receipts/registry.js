import {fingerprint,requireThat,sources} from './contract.js';
import {decodeBatch,eventKey,partition} from './decode.js';

export function emptyRegistry() {
  return {sequence:0, events:{}, partitions:{}, batches:{}};
}

function reconcile(previous, incoming, batch) {
  if (!previous) {
    requireThat(incoming.type !== 'void','UNKNOWN_EVENT','不能撤销尚未接收的事件',{id:incoming.id});
    return [{event:incoming,batch},'inserted'];
  }
  const old = previous.event;
  if (incoming.revision < old.revision) return [previous,'stale'];
  if (incoming.revision === old.revision) {
    requireThat(fingerprint(incoming)===fingerprint(old),'REVISION_CONFLICT','同号同修订内容冲突',
      {id:incoming.id,revision:incoming.revision});
    return [previous,'identical'];
  }
  requireThat(incoming.day === old.day,'PARTITION_MOVE','同一事件不得更换营业日，请撤销后以新事件补报',
    {id:incoming.id,previous:old.day,actual:incoming.day});
  const firstType = previous.firstType ?? old.type;
  requireThat(incoming.type === 'void' || firstType === incoming.type,
    'TYPE_CHANGE','事件修订必须保留原业务类型',{id:incoming.id});
  return [{event:incoming,batch,firstType},'corrected'];
}

export function stage(definition,current,input) {
  const decoded = decodeBatch(definition,input);
  const hash = fingerprint(decoded);
  const prior = current.batches[decoded.batch];
  if (Object.hasOwn(current.batches,decoded.batch)) {
    requireThat(prior.hash===hash,'BATCH_CONFLICT','同批次号已接收不同内容');
    return {state:current,receipt:{...prior,duplicate:true}};
  }
  const sequence = current.sequence+1;
  const events = {...current.events};
  const partitions = {...current.partitions};
  const receipt = {batch:decoded.batch, sequence, hash, inserted:0,corrected:0,identical:0,stale:0};
  const key = partition(decoded.store,decoded.source,decoded.day);
  const changed = new Set();
  for (const item of decoded.events) {
    const id = eventKey(item);
    const [winner,outcome] = reconcile(events[id],item,decoded.batch);
    if (winner !== events[id]) {
      events[id] = winner;
      changed.add(id);
    }
    receipt[outcome]++;
  }
  const entry = current.partitions[key];
  if (!entry || changed.size || decoded.seal && !entry.closed) {
    partitions[key] = {
      closed:Boolean(entry?.closed || decoded.seal),sequence,
      batches:[...(entry?.batches ?? []),decoded.batch],
    };
  }
  receipt.affected = changed.size;
  receipt.partition = key;
  receipt.closed = partitions[key].closed;
  const batches = {...current.batches,[decoded.batch]:receipt};
  return {state:{sequence,events,partitions,batches},receipt};
}

export function active(registry, store) {
  return Object.values(registry.events).filter(row => row.event.type !== 'void' &&
    (store===undefined || row.event.store===store)).sort((a,b) => a.event.at-b.event.at ||
      eventKey(a.event).localeCompare(eventKey(b.event)));
}

export function coverage(registry,store,days,needs=sources) {
  const cells = [];
  for (const day of days) {
    for (const source of needs) {
      const entry = registry.partitions[partition(store,source,day)];
      cells.push({day,source,closed:entry?.closed ?? false,sequence:entry?.sequence ?? null,
        batches:entry?.batches ?? []});
    }
  }
  return cells;
}

export function partitionEventList(registry,key) {
  return Object.values(registry.events).filter(({event}) =>
    partition(event.store,event.source,event.day)===key)
    .map(({event,batch}) => ({id:event.id,revision:event.revision,batch,state:event.type==='void'?'void':'active'}))
    .sort((a,b) => a.id.localeCompare(b.id));
}
