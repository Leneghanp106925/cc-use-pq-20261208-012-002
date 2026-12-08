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

export function plainReview(edition) {
  const {scope,report} = edition;
  const scopeName = report.kind==='store' ? scope.id : '片区 '+scope.id;
  const lines = [
    scope.day+' · '+scopeName+' · 活动售后复盘第 '+edition.number+' 版',
    '售后观察截止 '+scope.cutoff,
    '当前版 '+edition.id,
    '上次版 '+(edition.previous ?? '首次发布'),
    '',
  ];
  const campaignRows = report.kind==='store' ? report.campaigns :
    report.campaigns.map(item => ({...item,pending:[]}));
  for (const item of campaignRows) {
    const state = item.status ?? item.state;
    lines.push(item.campaign+' · 状态 '+state+'；核销 '+item.redeemed+' 笔，对应销售 '+money(item.sales)+
      '；已核对退款 '+money(item.refunds)+'（'+item.refundReceipts+' 笔）；净贡献 '+money(item.netContribution));
    if (item.pendingRefundAmount) lines.push('  其中待核对退款 '+money(item.pendingRefundAmount)+'，未计入扣减');
    for (const row of item.evidence ?? []) {
      lines.push('  退款证据 '+row.refund+'（修订 r'+row.revision+'，批次 '+row.batch+'，发生 '+row.day+
        '，小票 '+row.sale+'，'+money(row.amount)+'，'+(row.status==='verified' ? '已核对' : '待核对：'+row.issue)+'）');
    }
    for (const issue of item.pending ?? []) lines.push('  待核对 '+issue.code+' '+(issue.explanation ?? ''));
  }
  for (const row of report.reconciliation ?? []) {
    lines.push('对账 '+row.day+' · 财务日退款 '+money(row.finance.refunds)+'，活动承担 '+money(row.campaignRefunds)+
      (row.campaignPendingRefunds ? '，待核对 '+money(row.campaignPendingRefunds) : '')+
      '，其他小票 '+money(row.otherRefunds)+(row.reconciled ? '，金额对平' : '，未对平'));
  }
  return lines.join('\n')+'\n';
}
