import {mkdir,open,readFile,rename,rm,writeFile,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as pause} from 'node:timers/promises';
import {Fault,fingerprint,requireThat} from '../receipts/contract.js';
import {emptyRegistry} from '../receipts/registry.js';

const fileName = 'daybook.json';
const lockName = '.writing';
const schema = 1;

export async function atomicFile(filename,content) {
  const temp = filename+'.'+randomUUID();
  let file;
  try {
    file = await open(temp,'wx',0o600);
    await file.writeFile(content,'utf8');
    await file.sync();
    await file.close();
    file = null;
    await rename(temp,filename);
  } finally {
    if (file) await file.close();
    await rm(temp,{force:true});
  }
}

function initial(definition) {
  return {schema,definition:definition.hash,registry:emptyRegistry(),editions:{},latest:{},
    reviewEditions:{},reviewLatest:{}};
}

async function read(directory,definition) {
  const filename = join(directory,fileName);
  let raw;
  try {
    raw = await readFile(filename,'utf8');
  } catch (error) {
    if (error.code==='ENOENT') return initial(definition);
    throw error;
  }
  let document;
  try {
    document = JSON.parse(raw);
  } catch {
    throw new Fault('ARCHIVE_INTEGRITY','存档不可解析');
  }
  requireThat(document?.payload?.schema===schema && fingerprint(document.payload)===document.digest,
    'ARCHIVE_INTEGRITY','存档版本或校验值不一致');
  const {payload} = document;
  requireThat(payload.definition===definition.hash,'DEFINITION_CHANGED','已存档工作区的经营口径不同');
  requireThat(payload.registry && payload.latest && payload.editions,'ARCHIVE_INTEGRITY','缺少存档组成');
  payload.reviewEditions ??= {};
  payload.reviewLatest ??= {};
  return payload;
}

async function lock(directory,wait) {
  const file = join(directory,lockName);
  const stop = performance.now()+wait;
  while (true) {
    try {
      await mkdir(file);
    } catch (error) {
      if (error.code!=='EEXIST') throw error;
      if (performance.now()>=stop) throw new Fault('BUSY','另一个写入尚未完成，稍后可重试');
      await pause(25);
      continue;
    }
    try {
      await writeFile(join(file,'owner'),String(process.pid)+'\n',{flag:'wx',mode:0o600});
    } catch (error) {
      await rm(file,{recursive:true,force:true});
      throw error;
    }
    return async () => rm(file,{recursive:true,force:true});
  }
}

async function removeOrphan(directory) {
  const file = join(resolve(directory),lockName);
  const info = await lstat(file);
  requireThat(info.isDirectory() && !info.isSymbolicLink(),'LOCK_INVALID','工作区锁路径不是本地目录');
  const owner = (await readFile(join(file,'owner'),'ascii')).trim();
  requireThat(/^\d+$/.test(owner) && Number(owner)>1,'LOCK_INVALID','锁记录缺少有效进程标识');
  try {
    process.kill(Number(owner),0);
  } catch (error) {
    if (error.code==='ESRCH') {
      // Quarantine the exact orphan before another writer can claim the name.
      const quarantine = file+'.recovery-'+randomUUID();
      await rename(file,quarantine);
      const same = (await readFile(join(quarantine,'owner'),'ascii')).trim();
      requireThat(same===owner,'LOCK_OWNER_CHANGED','锁已变化，请检查保留的目录');
      await rm(quarantine,{recursive:true});
      return {recovered:true,pid:Number(owner)};
    }
    throw error;
  }
  throw new Fault('BUSY','记录中的持有进程仍然运行');
}

export async function recoverLock(directory) {
  const root = resolve(directory);
  const recovery = join(root,'.recovering');
  try {
    await mkdir(recovery);
  } catch (error) {
    if (error.code==='EEXIST') throw new Fault('BUSY','已有维护进程正在检查遗留锁');
    throw error;
  }
  try {
    return await removeOrphan(root);
  } finally {
    await rm(recovery,{recursive:true,force:true});
  }
}

export function openWorkspace(directory, definition,{wait=3000,save=atomicFile} = {}) {
  const root = resolve(directory);
  return {
    state() {
      return read(root,definition);
    },
    async transact(operation) {
      await mkdir(root,{recursive:true});
      const release = await lock(root,wait);
      try {
        const current = await read(root,definition);
        const planned = await operation(current);
        if (planned.state !== current) {
          const document = {payload:planned.state,digest:fingerprint(planned.state)};
          await save(join(root,fileName),JSON.stringify(document)+'\n');
        }
        return planned.result;
      } finally {
        await release();
      }
    },
  };
}
