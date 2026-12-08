export const day = '2026-12-04';
export const following = '2026-12-05';
export const last = '2026-12-06';

export function traffic(id,at,passers,entries,options={}) {
  return {id,at,type:'bucket',zone:'front',passers,entries,revision:1,...options};
}
export function sale(id,at,amount,options={}) {
  return {id,at,type:'sale',amount,sku:'bread',channel:'card',revision:1,...options};
}
export function refund(id,at,amount,origin,options={}) {
  return {id,at,type:'refund',amount,sale:origin,revision:1,...options};
}
export function touch(id,at,type,contact='anon-1',options={}) {
  return {id,at,type,campaign:'winter',contact,revision:1,...options};
}
export function local(day, stamp='09:00:00') {
  return day+'T'+stamp+'+08:00';
}
export function batch(batch,store,source,day,events=[],seal=true) {
  return {batch,store,source,day,events,seal};
}

export function initialBatches() {
  return [
    batch('yesterday','pine','traffic','2026-12-03',[traffic('p-prev',local('2026-12-03'),140,45)]),
    batch('visits-p','pine','traffic',day,[traffic('p-first',local(day),100,30),
      traffic('p-side',local(day,'09:15:00'),20,3,{zone:'side'})]),
    batch('trade-p','pine','pos',day,[sale('p1',local(day,'09:04:00'),3600),
      sale('p2',local(day,'14:00:00'),2900,{sku:'oil',channel:'cash'})]),
    batch('marketing-p','pine','marketing',day,[
      touch('received',local(day),'delivered'),touch('open',local(day,'09:02:00'),'opened'),
      touch('claim',local(day,'09:03:00'),'claimed'),
      touch('redeem',local(day,'09:05:00'),'redeemed','anon-1',{sale:'p1'}),
    ]),
    batch('late-p1','pine','pos',following,[refund('refund-p',local(following),900,'p1')]),
    batch('late-m1','pine','marketing',following),
    batch('late-p2','pine','pos',last),
    batch('visits-w','willow','traffic',day,[traffic('w-first',local(day),40,4)]),
    batch('trades-w','willow','pos',day,[sale('w1',local(day,'09:26:00'),1600)]),
    batch('marketing-w','willow','marketing',day),
    batch('wp-late1','willow','pos',following),
    batch('wp-late2','willow','pos',last),
    batch('wm-late1','willow','marketing',following),
    batch('wm-late2','willow','marketing',last),
  ];
}
