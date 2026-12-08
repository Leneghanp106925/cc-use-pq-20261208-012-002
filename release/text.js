function percent(units) {
  return units===null || units===undefined ? '未定' : (units/100).toFixed(2)+'%';
}

function money(cents) {
  return cents===null || cents===undefined ? '未定' : (cents/100).toFixed(2)+' 元';
}

export function plainReport(edition) {
  const {scope,report} = edition;
  const lines = [
    scope.day+' · '+scope.id+' · 营业日报第 '+edition.number+' 版',
    '当前版 '+edition.id,
    '上次版 '+(edition.previous ?? '首次发布'),
    '',
    '途经 '+(report.footfall?.passers ?? '未定')+'；入店 '+(report.footfall?.entries ?? '未定')+
      '；入店率 '+percent(report.footfall?.entryRate),
    '销售 '+money(report.trade?.gross)+'；退款 '+money(report.trade?.refunds)+'；实收净额 '+money(report.trade?.net),
    '订单笔数 '+(report.trade?.receipts ?? '未定')+'；每百次入店的订单数 '+percent(report.ratios.ticketsPerVisit),
  ];
  if (report.comparison) lines.push('客流对比：'+report.comparison.explanation);
  if (report.readyStores!==undefined) lines.push('已报齐门店 '+report.readyStores+'/'+report.totalStores);
  for (const item of report.campaigns) {
    lines.push(item.campaign+' · 送达 '+item.delivered+'，打开 '+item.opened+'，领券 '+item.claimed+
      '，核销 '+item.redeemed+'；核销率 '+percent(item.redemptionRate)+'；对应销售 '+money(item.sales));
  }
  for (const item of report.alerts ?? []) lines.push('提示 '+item.explanation);
  return lines.join('\n')+'\n';
}
