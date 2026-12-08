import {adjacent,date,requireThat} from '../receipts/contract.js';
import {rate} from '../daybook/visitors.js';

function dates(first,last) {
  date(first);
  date(last);
  requireThat(first<=last,'INPUT','开始日不能晚于结束日');
  const result = [];
  for (let day=first;day<=last;day=adjacent(day,1)) {
    requireThat(result.length<31,'INPUT','经营日序列最多为三十一日');
    result.push(day);
  }
  return result;
}

function sample(edition) {
  const {report} = edition;
  return {
    status:'published',edition:edition.id,number:edition.number,registrySequence:edition.registrySequence,
    passers:report.footfall.passers,entries:report.footfall.entries,
    sales:report.trade.gross,refunds:report.trade.refunds,net:report.trade.net,
    tickets:report.trade.receipts,entryRate:report.footfall.entryRate,
    ticketsPerVisit:report.ratios.ticketsPerVisit,
    campaigns:report.campaigns.map(({campaign,delivered,redeemed,sales}) => ({campaign,delivered,redeemed,sales})),
  };
}

function summarized(series) {
  const output = {passers:0,entries:0,sales:0,refunds:0,net:0,tickets:0};
  for (const record of series) {
    if (record.status!=='published') continue;
    for (const key of Object.keys(output)) output[key] += record[key];
  }
  return {...output,entryRate:rate(output.entries,output.passers),
    ticketsPerVisit:rate(output.tickets,output.entries)};
}

function changes(samples) {
  const result = [];
  let previous = null;
  for (const item of samples) {
    if (item.status!=='published') {
      previous = null;
      continue;
    }
    if (previous) {
      result.push({
        from:previous.day,to:item.day,net:item.net-previous.net,
        entries:item.entries-previous.entries,
        entryRate:item.entryRate===null || previous.entryRate===null ? null : item.entryRate-previous.entryRate,
      });
    }
    previous = item;
  }
  return result;
}

function campaignPeriod(samples) {
  const groups = new Map();
  for (const item of samples) {
    for (const record of item.campaigns ?? []) {
      const row = groups.get(record.campaign) ?? {campaign:record.campaign,deliveries:0,redemptions:0,sales:0};
      row.deliveries += record.delivered;
      row.redemptions += record.redeemed;
      row.sales += record.sales;
      groups.set(record.campaign,row);
    }
  }
  return [...groups.values()].sort((a,b) => a.campaign.localeCompare(b.campaign));
}

export function publishedSeries(saved,scope,last,requested={}) {
  const window = dates(scope.day,last);
  requireThat(requested && typeof requested==='object' && !Array.isArray(requested) &&
    Object.keys(requested).every(day => window.includes(day)),'INPUT','指定的日报超出区间');
  const samples = window.map(day => {
    const id = requested[day] ?? saved.latest[[scope.kind,scope.id,day].join('/')];
    if (!id) return {day,status:'unpublished'};
    requireThat(typeof id==='string' && /^[a-f0-9]{64}$/.test(id),'INPUT','指定的日报编号无效',{day});
    const record = saved.editions[id];
    requireThat(record && record.scope.day===day && record.scope.kind===scope.kind && record.scope.id===scope.id,
      'SERIES_SCOPE','日报版本不属于序列中的同一范围和日期',{day});
    return {day,...sample(record)};
  });
  const missing = samples.filter(item => item.status==='unpublished').map(item => item.day);
  const subtotal = summarized(samples);
  return {
    kind:scope.kind,id:scope.id,first:scope.day,last,missing,
    complete:missing.length===0,publishedDays:samples.length-missing.length,
    series:samples,observed:subtotal,total:missing.length ? null : subtotal,
    changes:changes(samples),campaigns:campaignPeriod(samples),
  };
}
