import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {adjacent,date,dayAt,loadDefinition,time,fingerprint} from '../receipts/contract.js';
import {decodeBatch} from '../receipts/decode.js';
import {active,coverage,emptyRegistry,stage,partitionEventList} from '../receipts/registry.js';
import {decodePacket,packetText} from '../receipts/packet.js';
import {readBundle} from '../receipts/bundle.js';
import {daybook} from '../release/service.js';
import {batch,day,following,local,refund,sale,traffic,touch} from '../scenarios/data.js';

const raw = JSON.parse(await readFile(new URL('../scenarios/shops.json',import.meta.url),'utf8'));
const definition = loadDefinition(raw);

async function work(t) {
  const root = await mkdtemp(join(tmpdir(),'daybook-intake-test-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}

test('营业日按门店日界，严格拒绝虚构的日期和时钟',() => {
  assert.equal(date('2028-02-29'),'2028-02-29');
  assert.throws(() => date('2026-02-29'),{code:'INPUT'});
  assert.throws(() => time('2026-12-04T24:00:00+08:00'),{code:'INPUT'});
  assert.throws(() => time('2026-12-04T14:00:00'),{code:'INPUT'});
  assert.equal(adjacent('2026-12-31',1),'2027-01-01');
  const at = time(local(following,'03:30:00'));
  assert.equal(dayAt(at,180),following);
  assert.equal(dayAt(at,240),day);
  assert.equal(time('2026-12-04T04:00:00Z'),time(local(day,'12:00:00')));
  assert.equal(dayAt(time(local(following,'03:00:00')),180),following);
});

test('配置口径稳定排序并拒绝坏门店、区域和活动',() => {
  const reversed = {...raw,stores:[...raw.stores].reverse()};
  assert.equal(loadDefinition(reversed).hash,definition.hash);
  const a = structuredClone(raw);
  a.stores[0].zones.push(a.stores[0].zones[0]);
  assert.throws(() => loadDefinition(a),{code:'INPUT'});
  const b = structuredClone(raw);
  b.campaigns[0].last = '2026-11-30';
  assert.throws(() => loadDefinition(b),{code:'INPUT'});
  const c = structuredClone(raw);
  c.stores[0].cutover = 900;
  assert.throws(() => loadDefinition(c),{code:'INPUT'});
  const d = structuredClone(raw);
  d.stores.push(d.stores[0]);
  assert.throws(() => loadDefinition(d),{code:'INPUT'});
});

test('按来源核验输入单位、区域和营业日，夹具不会落静默坏数据',() => {
  const cases = [
    {source:'traffic',record:traffic('a',local(day),1,2),code:'INPUT'},
    {source:'traffic',record:traffic('a',local(day,'09:01:00'),3,1),code:'INPUT'},
    {source:'traffic',record:traffic('a',local(day),3,1,{zone:'unknown'}),code:'INPUT'},
    {source:'pos',record:sale('a',local(day),-5),code:'INPUT'},
    {source:'pos',record:sale('a',local(day),500,{channel:'other'}),code:'INPUT'},
    {source:'pos',record:refund('a',local(day),500,''),code:'INPUT'},
    {source:'marketing',record:touch('a',local(day),'received'),code:'INPUT'},
    {source:'marketing',record:touch('a',local(day),'delivered','anon-1',{campaign:'missing'}),code:'INPUT'},
    {source:'pos',record:sale('a',local(following,'02:59:00'),30),code:'DAY_MISMATCH',store:'pine',day:following},
  ];
  for (const row of cases) {
    assert.throws(() => decodeBatch(definition,batch('batch',row.store ?? 'pine',row.source,row.day ?? day,[row.record])),
      {code:row.code});
  }
  const midnight = sale('late',local(following,'03:15:00'),200);
  assert.equal(decodeBatch(definition,batch('a','willow','pos',day,[midnight])).events[0].day,day);
  assert.equal(decodeBatch(definition,batch('b','pine','pos',following,[midnight])).events[0].day,following);
});

test('同批和同修订幂等，新版本替换，低版本补到只记陈旧',() => {
  const one = batch('first','pine','pos',day,[sale('s',local(day),100)],false);
  const start = stage(definition,emptyRegistry(),one);
  assert.equal(start.receipt.inserted,1);
  assert.equal(start.receipt.closed,false);
  const exact = stage(definition,start.state,one);
  assert.equal(exact.receipt.duplicate,true);
  assert.equal(exact.state,start.state);
  const second = stage(definition,start.state,{...one,batch:'second',seal:true});
  assert.equal(second.receipt.identical,1);
  assert.equal(second.receipt.closed,true);
  const interval = coverage(second.state,'pine',[day],['pos']);
  assert.deepEqual(interval[0].batches,['first','second']);
  const correction = batch('edit','pine','pos',day,[sale('s',local(day),200,{revision:3})]);
  const changed = stage(definition,second.state,correction);
  assert.equal(changed.receipt.corrected,1);
  assert.equal(active(changed.state,'pine')[0].event.amount,200);
  const low = stage(definition,changed.state,{...one,batch:'old'});
  assert.equal(low.receipt.stale,1);
  assert.deepEqual(coverage(low.state,'pine',[day],['pos'])[0].batches,['first','second','edit']);
  assert.equal(active(low.state,'pine')[0].event.revision,3);
  assert.equal(start.state.events['pine/pos/s'].event.amount,100);
});

test('事件移动、类型变更和同修订冲突维持旧状态',() => {
  const first = batch('original','pine','pos',day,[sale('s',local(day),200)]);
  const registry = stage(definition,emptyRegistry(),first).state;
  const snap = fingerprint(registry);
  const bad = [
    {input:{...first,events:[sale('s',local(day),201)]},code:'BATCH_CONFLICT'},
    {input:batch('move','pine','pos',following,[sale('s',local(following),444,{revision:3})]),code:'PARTITION_MOVE'},
    {input:batch('flip','pine','pos',day,[refund('s',local(day),1,'missing',{revision:3})]),code:'TYPE_CHANGE'},
    {input:batch('tie','pine','pos',day,[sale('s',local(day),111)]),code:'REVISION_CONFLICT'},
    {input:batch('unknown','pine','pos',day,[{id:'z',type:'void',revision:3,at:local(day)}]),code:'UNKNOWN_EVENT'},
  ];
  for (const {input,code} of bad) {
    assert.throws(() => stage(definition,registry,input),{code});
    assert.equal(fingerprint(registry),snap);
  }
});

test('撤销可追溯且只有新的相同业务修订可恢复',() => {
  const initial = stage(definition,emptyRegistry(),batch('first','pine','pos',day,[sale('s',local(day),199)]));
  const next = stage(definition,initial.state,batch('second','pine','pos',day,[
    {type:'void',id:'s',at:local(day),revision:2},
  ]));
  assert.deepEqual(active(next.state),[]);
  assert.deepEqual(partitionEventList(next.state,'pine/pos/'+day),[
    {id:'s',revision:2,batch:'second',state:'void'},
  ]);
  assert.throws(() => stage(definition,next.state,batch('bad','pine','pos',day,[
    refund('s',local(day),99,'forward',{revision:3}),
  ])),{code:'TYPE_CHANGE'});
  const valid = stage(definition,next.state,batch('third','pine','pos',day,[sale('s',local(day),99,{revision:3})]));
  assert.equal(active(valid.state)[0].event.amount,99);
  assert.ok(coverage(valid.state,'pine',[day],['pos'])[0].closed);
});

test('流式收件校验线级可重复，坏包及体积门槛拒绝',async t => {
  const folder = await work(t);
  const file = join(folder,'inbox.ndjson');
  const sample = batch('packet','pine','marketing',day,[
    touch('delivery',local(day),'delivered'),touch('click',local(day,'09:09:00'),'opened'),
  ]);
  const packet = packetText(sample);
  await writeFile(file,packet.replaceAll('\n','\r\n'));
  assert.deepEqual(await decodePacket(file),sample);
  await assert.rejects(decodePacket(file,{maxRows:1}),{code:'PACKET_LIMIT'});
  await assert.rejects(decodePacket(file,{maxBytes:20}),{code:'PACKET_LIMIT'});
  await writeFile(file,packet.replace('delivery','changed'));
  await assert.rejects(decodePacket(file),{code:'PACKET_INTEGRITY'});
  await writeFile(file,packet+'{}\n');
  await assert.rejects(decodePacket(file),{code:'PACKET_FORMAT'});
  await writeFile(file,packet.split('\n').slice(0,2).join('\n'));
  await assert.rejects(decodePacket(file),{code:'PACKET_FORMAT'});
});

test('交接清单只接收比对过的本地普通文件',async t => {
  const folder = await work(t);
  const name = 'source.ndjson';
  const file = join(folder,name);
  const list = join(folder,'list.json');
  const source = batch('packet','pine','pos',day);
  const body = packetText(source);
  const item = {name,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')};
  const manifest = packets => JSON.stringify({format:'retail-inbox-1',packets});
  await writeFile(file,body);
  await writeFile(list,manifest([item]));
  assert.deepEqual(await readBundle(list),[source]);
  await writeFile(list,manifest([item,item]));
  await assert.rejects(readBundle(list),{code:'BUNDLE_FORMAT'});
  await writeFile(list,manifest([{...item,sha256:'0'.repeat(64)}]));
  await assert.rejects(readBundle(list),{code:'BUNDLE_INTEGRITY'});
  await symlink(file,join(folder,'linked.ndjson'));
  await writeFile(list,manifest([{...item,name:'linked.ndjson'}]));
  await assert.rejects(readBundle(list),{code:'BUNDLE_INTEGRITY'});
  await writeFile(list,manifest([{...item,name:'../source.ndjson'}]));
  await assert.rejects(readBundle(list),{code:'BUNDLE_FORMAT'});
});

test('组合交接中最后一件违规时第一件未取得入库或封账资格',async t => {
  const folder = await work(t);
  const app = daybook(folder,definition);
  const first = batch('ok','pine','traffic',day,[traffic('right',local(day),11,4)]);
  const bad = batch('bad','pine','pos',day,[sale('bad',local(day),-5)]);
  await assert.rejects(app.ingestBundle([first,bad]),{code:'INPUT'});
  const trace = await app.trace('pine',day);
  assert.ok(trace.every(row => !row.closed && !row.events.length && row.sequence===null));
  await assert.rejects(readFile(join(folder,'daybook.json')),{code:'ENOENT'});
  assert.deepEqual((await app.ingestBundle([first])).receipts.map(x => x.sequence),[1]);
  const revised = await app.trace('pine',day);
  assert.equal(revised[0].closed,true);
  assert.equal(revised[0].events[0].id,'right');
});
