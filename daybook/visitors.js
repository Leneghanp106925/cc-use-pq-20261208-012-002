export function rate(numerator,denominator) {
  return denominator > 0 ? Math.round(numerator/denominator*10000) : null;
}

function hours(minutes) {
  const offset = minutes%1440;
  return String(Math.floor(offset/60)).padStart(2,'0')+':'+String(offset%60).padStart(2,'0');
}

export function visitsOf(day, store, data) {
  const aggregate = new Map(store.zones.map(zone => [zone,{zone,buckets:0,passers:0,entries:0}]));
  const seen = new Set();
  const issues = [];
  const series = new Map();
  for (const row of data) {
    if (row.source !== 'traffic' || row.day !== day) continue;
    const identity = row.zone+'/'+row.at;
    if (seen.has(identity)) {
      issues.push({code:'DUPLICATE_BUCKET',zone:row.zone,at:row.at});
      continue;
    }
    seen.add(identity);
    const tally = aggregate.get(row.zone);
    tally.buckets++;
    tally.passers+=row.passers;
    tally.entries+=row.entries;
    const minute = (Math.floor(row.at/60000)+480)%1440;
    const stamp = row.at - row.at%3600000;
    const hour = series.get(stamp) ?? {at:stamp,label:hours(minute-minute%60),passers:0,entries:0};
    hour.passers+=row.passers;
    hour.entries+=row.entries;
    series.set(stamp,hour);
  }
  const totals = {passers:0,entries:0,buckets:0};
  const zones = [...aggregate.values()].map(zone => {
    totals.passers+=zone.passers;
    totals.entries+=zone.entries;
    totals.buckets+=zone.buckets;
    return {...zone,entryRate:rate(zone.entries,zone.passers)};
  });
  return {...totals,zones,issues,entryRate:rate(totals.entries,totals.passers),
    hours:[...series.values()].sort((a,b) => a.at-b.at)};
}

export function compareVisits(previous,current) {
  if (!previous || !current) return {status:'unavailable',change:null,explanation:'缺少可用客流分母'};
  const change = {
    passers:current.passers-previous.passers,
    entries:current.entries-previous.entries,
    entryRate:previous.entryRate===null || current.entryRate===null ? null :
      current.entryRate-previous.entryRate,
  };
  let explanation = '客流变化需要结合门店现场核对';
  if (!change.entries) explanation = '进店人数持平';
  else if (change.entries<0 && change.passers<0 && change.entryRate!==null && change.entryRate>=0) {
    explanation = '进店人数减少，主要观察到途经人数减少';
  } else if (change.entries<0 && change.entryRate!==null && change.entryRate<0) {
    explanation = change.passers<0 ? '途经人数和入店转化同时降低' : '途经人数未降，入店转化降低';
  }
  return {status:'available',change,explanation};
}
