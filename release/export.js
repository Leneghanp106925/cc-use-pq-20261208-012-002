import {mkdir,readFile,rm,rename,lstat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fingerprint,requireThat} from '../receipts/contract.js';

function cell(value) {
  if (value===null || value===undefined) return '';
  if (typeof value==='number' || typeof value==='boolean') return String(value);
  const source = String(value);
  const guarded = /^[=+@\-\r\t]/.test(source) ? "'"+source : source;
  return '"'+guarded.replaceAll('"','""')+'"';
}

function csv(head,rows) {
  return '\ufeff'+[head,...rows].map(row => row.map(cell).join(',')).join('\r\n')+'\r\n';
}

function summary(edition) {
  const {scope,report} = edition;
  return csv(['范围','编号','营业日','版号','途经','入店','入店率基点','销售分','退款分','实收分','成交笔数','入店每万次成交'],
    [[scope.kind,scope.id,scope.day,edition.number,report.footfall?.passers,report.footfall?.entries,
      report.footfall?.entryRate,report.trade?.gross,report.trade?.refunds,report.trade?.net,report.trade?.receipts,
      report.ratios.ticketsPerVisit]]);
}

function campaigns(report) {
  return csv(['活动','查齐至','状态','送达','打开','领券','核销','归因购买额分','核销率基点'],
    report.campaigns.map(row => [
      row.campaign,row.through,row.state,row.delivered,row.opened,row.claimed,row.redeemed,row.sales,row.redemptionRate,
    ]));
}

function sources(report) {
  const stores = report.store ? [report] : report.stores;
  const rows = stores.flatMap(store => store.inputs.map(input => [
    store.store,input.day,input.source,input.closed,input.sequence,input.batches.join(' '),
  ]));
  return csv(['门店','来源营业日','来源','已报齐','接收序号','收件批次'],rows);
}

function details(report) {
  const zones = report.footfall?.zones ?? [];
  const departments = report.trade?.products ?? [];
  return {
    'zones.csv':csv(['区域','十五分钟桶','途经','入店','入店率基点'],
      zones.map(zone => [zone.zone,zone.buckets,zone.passers,zone.entries,zone.entryRate])),
    'products.csv':csv(['商品','销售分','退款分','实收分','成交笔数'],
      departments.map(row => [row.key,row.gross,row.refunds,row.net,row.receipts])),
  };
}

async function verify(target, manifest) {
  const saved = JSON.parse(await readFile(join(target,'manifest.json'),'utf8'));
  requireThat(fingerprint(saved)===fingerprint(manifest),'EXPORT_CONFLICT','同一日报导出目录已被改动');
  for (const record of manifest.files) {
    const info = await lstat(join(target,record.file));
    requireThat(info.isFile() && !info.isSymbolicLink(),'EXPORT_CONFLICT','导出物不是普通文件');
    const actual = await readFile(join(target,record.file),'utf8');
    requireThat(record.bytes===Buffer.byteLength(actual) && record.digest===fingerprint(actual),
      'EXPORT_CONFLICT','文件内容与交付清单不一致',{file:record.file});
  }
}

export function editionFiles(edition) {
  return {
    'summary.csv':summary(edition),'campaigns.csv':campaigns(edition.report),
    'sources.csv':sources(edition.report),...details(edition.report),
  };
}

export async function exportEdition(edition,location) {
  requireThat(edition?.report?.status==='closed' && /^[a-f0-9]{64}$/.test(edition.id),'EXPORT','只能导出正式日报');
  const path = resolve(location);
  await mkdir(path,{recursive:true});
  const target = join(path,edition.id);
  const files = editionFiles(edition);
  const manifest = {edition:edition.id,editionNumber:edition.number,scope:edition.scope,
    files:Object.entries(files).map(([file,content]) => ({
      file,bytes:Buffer.byteLength(content),digest:fingerprint(content),
    }))};
  const temp = target+'.stage-'+randomUUID();
  try {
    await mkdir(temp);
    for (const [file,content] of Object.entries(files)) await writeFile(join(temp,file),content,'utf8');
    await writeFile(join(temp,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    try {
      await rename(temp,target);
      return {directory:target,manifest,reused:false};
    } catch (error) {
      if (!['ENOTEMPTY','EEXIST'].includes(error.code)) throw error;
      await verify(target,manifest);
      return {directory:target,manifest,reused:true};
    }
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}
