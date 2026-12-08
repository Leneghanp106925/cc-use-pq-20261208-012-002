import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {Fault,canonical,keys,number,requireThat} from './contract.js';

export function packetText(input) {
  const {events,...head} = input;
  const header = JSON.stringify({format:'retail-packet-1',...head});
  const records = events.map(event => JSON.stringify(canonical(event)));
  const verifier = createHash('sha256');
  for (const record of records) verifier.update(record+'\n');
  const trailer = {rows:records.length,digest:verifier.digest('hex')};
  return [header,...records,JSON.stringify(trailer),''].join('\n');
}

function record(value,ordinal) {
  try {
    const parsed = JSON.parse(value);
    requireThat(parsed && typeof parsed==='object' && !Array.isArray(parsed),
      'PACKET_FORMAT','收件行必须是对象',{ordinal});
    return parsed;
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault('PACKET_FORMAT','收件行不是有效 JSON',{ordinal});
  }
}

export async function decodePacket(filename,{maxBytes=15_000_000,maxRows=10_000} = {}) {
  const stream = createReadStream(filename,{encoding:'utf8'});
  const reader = createInterface({input:stream,crlfDelay:Infinity});
  const verifier = createHash('sha256');
  const events = [];
  let header;
  let trailer;
  let lineNumber = 0;
  let bytes = 0;
  try {
    for await (const line of reader) {
      lineNumber++;
      bytes += Buffer.byteLength(line)+1;
      requireThat(bytes <= maxBytes,'PACKET_LIMIT','收件件体过大');
      requireThat(line.length>0 && Buffer.byteLength(line)<64*1024,
        'PACKET_FORMAT','收件行为空或过长',{ordinal:lineNumber});
      requireThat(!trailer,'PACKET_FORMAT','校验尾之后还有记录',{ordinal:lineNumber});
      const value = record(line,lineNumber);
      if (!header) {
        keys(value,['format','batch','store','source','day','seal'],'收件抬头');
        requireThat(value.format==='retail-packet-1','PACKET_FORMAT','收件协议版本无效');
        const {format,...fields} = value;
        header = fields;
      } else if (Object.hasOwn(value,'digest') || Object.hasOwn(value,'rows')) {
        keys(value,['rows','digest'],'收件校验尾');
        trailer = value;
      } else {
        requireThat(events.length<maxRows,'PACKET_LIMIT','收件行数过多');
        verifier.update(JSON.stringify(canonical(value))+'\n');
        events.push(value);
      }
    }
  } finally {
    reader.close();
    stream.destroy();
  }
  requireThat(header && trailer,'PACKET_FORMAT','缺少收件抬头或校验尾');
  const count = number(trailer.rows,0,maxRows,'收件校验行数');
  requireThat(count===events.length && trailer.digest===verifier.digest('hex'),
    'PACKET_INTEGRITY','完整收件的行数或摘要不一致',{expected:count,actual:events.length});
  return {...header,events};
}
