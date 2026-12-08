import {createHash} from 'node:crypto';

export class Fault extends Error {
  constructor(code,message,detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export function requireThat(value,code,message,detail) {
  if (!value) throw new Fault(code,message,detail);
}

export function keys(value,allowed,label) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key)),
    'INPUT',label+'字段不符合约定');
  return value;
}

export function label(value,field) {
  requireThat(typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value),
    'INPUT',field+'必须为小写标识');
  return value;
}

export function number(value,min,max,field) {
  requireThat(Number.isSafeInteger(value) && value >= min && value <= max,'INPUT',field+'超出有效范围');
  return value;
}

export function date(value) {
  const parsed = typeof value === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value+'T00:00:00Z') : NaN;
  requireThat(Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(value+'T'),
    'INPUT','日期必须为有效的 YYYY-MM-DD');
  return value;
}

export function time(value) {
  const parsed = typeof value === 'string' &&
    /^20\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[-+]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value) : NaN;
  requireThat(Number.isFinite(parsed),'INPUT','时刻必须带明确时区和秒数');
  date(value.slice(0,10));
  return parsed;
}

export function adjacent(day,delta) {
  return new Date(Date.parse(date(day)+'T00:00:00Z') + delta*86400000).toISOString().slice(0,10);
}

export function dayAt(at,cutover) {
  return new Date(at+(480-cutover)*60000).toISOString().slice(0,10);
}

export const sources = Object.freeze(['traffic','pos','marketing']);

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])]));
  }
  return value;
}

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

export function loadDefinition(spec) {
  keys(spec,['stores','campaigns'],'经营口径');
  requireThat(Array.isArray(spec.stores) && spec.stores.length > 0 && spec.stores.length <= 100,
    'INPUT','需要一至一百家门店');
  requireThat(Array.isArray(spec.campaigns) && spec.campaigns.length <= 200,
    'INPUT','活动配置无效');
  const stores = new Map();
  const campaigns = new Map();
  for (const item of spec.stores) {
    keys(item,['id','region','cutover','zones'],'门店');
    const id = label(item.id,'门店');
    requireThat(!stores.has(id),'INPUT','门店重复');
    requireThat(Array.isArray(item.zones) && item.zones.length && item.zones.length <= 20,
      'INPUT','门店区域无效');
    const zones = [...new Set(item.zones.map(zone => label(zone,'客流区域')))].sort();
    requireThat(zones.length === item.zones.length,'INPUT','客流区域重复');
    stores.set(id,{id,region:label(item.region,'片区'),
      cutover:number(item.cutover,0,600,'日界偏移'),zones});
  }
  for (const item of spec.campaigns) {
    keys(item,['id','first','last','redeemHours'],'活动');
    const id = label(item.id,'活动');
    const first = date(item.first);
    const last = date(item.last);
    requireThat(!campaigns.has(id) && first<=last,'INPUT','活动范围无效');
    campaigns.set(id,{id,first,last,redeemHours:number(item.redeemHours,1,168,'核销时限')});
  }
  const normalized = {
    stores:[...stores.values()].sort((a,b) => a.id.localeCompare(b.id)),
    campaigns:[...campaigns.values()].sort((a,b) => a.id.localeCompare(b.id)),
  };
  return {stores,campaigns,normalized,hash:fingerprint(normalized)};
}
