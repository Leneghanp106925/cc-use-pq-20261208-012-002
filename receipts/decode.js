import {date,dayAt,keys,label,number,requireThat,sources,time} from './contract.js';

const common = ['id','revision','at','type'];
const stages = Object.freeze(['delivered','opened','claimed','redeemed']);
const tender = Object.freeze(['card','cash','online']);

function traffic(input,store,base) {
  keys(input,[...common,'zone','passers','entries'],'客流');
  requireThat(input.type === 'bucket','INPUT','未知客流类型');
  const zone = label(input.zone,'区域');
  requireThat(store.zones.includes(zone),'INPUT','客流区域无效');
  const passers = number(input.passers,0,1000000,'途经人数');
  const entries = number(input.entries,0,passers,'入店人数');
  requireThat(base.at % 900000 === 0,'INPUT','客流时间须对齐十五分钟桶');
  return {...base,zone,passers,entries};
}

function pos(input,base) {
  const amount = number(input.amount,1,100000000,'金额分');
  if (base.type === 'sale') {
    keys(input,[...common,'amount','channel','sku'],'销售');
    requireThat(tender.includes(input.channel),'INPUT','收款渠道无效');
    return {...base,amount,channel:input.channel,sku:label(input.sku,'商品')};
  }
  keys(input,[...common,'amount','sale'],'退款');
  requireThat(base.type === 'refund','INPUT','未知交易类型');
  return {...base,amount,sale:label(input.sale,'原小票')};
}

function marketing(input,definition,base) {
  keys(input,[...common,'campaign','contact',...(base.type==='redeemed'?['sale']:[])],'活动');
  requireThat(stages.includes(base.type),'INPUT','未知活动阶段');
  const campaign = label(input.campaign,'活动');
  const spec = definition.campaigns.get(campaign);
  requireThat(spec,'INPUT','活动未登记');
  if (base.type === 'delivered') {
    requireThat(base.day>=spec.first && base.day<=spec.last,'INPUT','送达超出活动日');
  }
  const contact = label(input.contact,'合成触达编号');
  return {...base,campaign,contact,...(base.type === 'redeemed' ? {sale:label(input.sale,'核销小票')} : {})};
}

function decodeEvent(definition,store,source,day,input,ordinal) {
  requireThat(input && typeof input === 'object','INPUT','批次记录必须为对象',{ordinal});
  const at = time(input.at);
  const computed = dayAt(at,store.cutover);
  requireThat(computed === day,'DAY_MISMATCH','事件不属于声明营业日',{ordinal,day,computed});
  const base = {id:label(input.id,'来源事件'),revision:number(input.revision,1,100000,'修订版本'),
    at,day,store:store.id,source,type:input.type};
  if (input.type === 'void') {
    keys(input,common,'撤销');
    return base;
  }
  if (source === 'traffic') return traffic(input,store,base);
  if (source === 'pos') return pos(input,base);
  return marketing(input,definition,base);
}

export function decodeBatch(definition,input) {
  keys(input,['batch','store','source','day','seal','events'],'收件批次');
  const batch = label(input.batch,'批次号');
  const store = definition.stores.get(label(input.store,'门店'));
  requireThat(store,'INPUT','门店未登记');
  requireThat(sources.includes(input.source),'INPUT','未知来源');
  const day = date(input.day);
  requireThat(typeof input.seal === 'boolean','INPUT','请注明来源是否已报齐');
  requireThat(Array.isArray(input.events) && input.events.length<=10000,'INPUT','批次事件数量无效');
  const events = input.events.map((event,i) => decodeEvent(definition,store,input.source,day,event,i+1));
  return {batch,store:store.id,source:input.source,day,seal:input.seal,events};
}

export function eventKey(event) {
  return [event.store,event.source,event.id].join('/');
}

export function partition(store,source,day) {
  return [store,source,day].join('/');
}
