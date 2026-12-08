import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {Fault,loadDefinition,requireThat} from './receipts/contract.js';
import {daybook} from './release/service.js';
import {recoverLock} from './release/storage.js';
import {plainReport,plainReview} from './release/text.js';
import {decodePacket} from './receipts/packet.js';
import {readBundle} from './receipts/bundle.js';
import {editionFiles,exportEdition} from './release/export.js';
import {checkDelivery} from './release/verify.js';

const arity = {ingest:1,'ingest-packet':1,'ingest-bundle':1,series:4,'pinned-series':5,export:2,'verify-export':2,
  compare:2,closeout:3,preview:3,publish:3,read:1,history:3,'source-proof':1,trace:2,'recover-lock':0,
  review:4,'publish-review':4,'read-review':1,'review-history':4};

async function json(file) {
  const bytes = await readFile(file);
  requireThat(bytes.length<=15000000,'INPUT','输入文件过大');
  try {
    return JSON.parse(bytes);
  } catch {
    throw new Fault('INPUT','输入文件不是有效的 JSON');
  }
}

async function main(argv) {
  if (!argv.length || argv.includes('--help')) {
    process.stdout.write('门店经营日报\n使用方式：node daybook.js <口径JSON> <工作区> <命令> [参数]\n'+
      '命令：ingest/ingest-packet/ingest-bundle 文件，preview/closeout/publish/history store|region 编号 日期，read 日报编号，compare 旧版 新版，series 范围 编号 首日 末日，pinned-series 同前再加指定日报JSON，export 日报编号 输出目录，verify-export 日报编号 交付件路径，trace 门店 日期，source-proof 批次号，recover-lock\n'+
      '活动复盘：review/publish-review/review-history store|region 编号 营业日 售后观察截止时刻，read-review 复盘编号（截止时刻为带时区的 ISO 时间）\n');
    return;
  }
  const text = argv.at(-1)==='--text';
  if (text) argv = argv.slice(0,-1);
  const [spec,folder,operation,...parameters] = argv;
  requireThat(spec && folder && Object.hasOwn(arity,operation) && arity[operation]===parameters.length,
    'INPUT','参数有误，请使用 --help 查看');
  requireThat(!text || ['read','publish','read-review','publish-review'].includes(operation),
    'INPUT','文本报告仅用于已发布版本');
  const workspace = resolve(folder);
  if (operation==='recover-lock') {
    console.log(JSON.stringify(await recoverLock(workspace)));
    return;
  }
  const app = daybook(workspace,loadDefinition(await json(spec)));
  const [a,b,c] = parameters;
  const input = {kind:a,id:b,day:c};
  let result;
  if (operation==='ingest') result = await app.ingest(await json(a));
  else if (operation==='ingest-packet') result = await app.ingest(await decodePacket(a));
  else if (operation==='ingest-bundle') result = await app.ingestBundle(await readBundle(a));
  else if (operation==='series') result = await app.series(input,parameters[3]);
  else if (operation==='pinned-series') result = await app.series(input,parameters[3],await json(parameters[4]));
  else if (operation==='review') result = await app.review({...input,cutoff:parameters[3]});
  else if (operation==='publish-review') result = await app.publishReview({...input,cutoff:parameters[3]});
  else if (operation==='review-history') result = await app.reviewHistory({...input,cutoff:parameters[3]});
  else if (operation==='read-review') result = await app.readReview(a);
  else if (operation==='verify-export') result = await checkDelivery(b,await app.read(a),editionFiles);
  else if (operation==='export') result = await exportEdition(await app.read(a),b);
  else if (operation==='compare') result = await app.compare(a,b);
  else if (operation==='read') result = await app.read(a);
  else if (operation==='source-proof') result = await app.sourceProof(a);
  else if (operation==='trace') result = await app.trace(a,b);
  else result = await app[operation](input);
  process.stdout.write(text ?
    (operation==='read-review' || operation==='publish-review' ? plainReview(result) : plainReport(result)) :
    JSON.stringify(result,null,2)+'\n');
}

main(process.argv.slice(2)).catch(error => {
  const known = error instanceof Fault;
  console.error(JSON.stringify({code:known ? error.code:'IO',message:error.message,
    ...(known && error.detail ? {detail:error.detail} : {})}));
  process.exitCode = 1;
});
