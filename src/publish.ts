import {lstat,mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';

/** Stage beside each destination, including a --save-layout on another volume.
 * Keep all old files until the last artifact has been installed. */
export async function publish(entries:[string,string|Buffer][]) {
  const staged:{path:string;dir:string;installed:boolean;saved:boolean}[]=[];
  let cleanup=true;
  try {
    for(const [path,data] of entries) {
      const dir=await mkdtemp(join(dirname(path),'.portograph-'));
      staged.push({dir,path,installed:false,saved:false});
      await writeFile(join(dir,'new'),data);
    }
    for(const f of staged){
      const stat=await lstat(f.path).catch((e:NodeJS.ErrnoException)=>{
        if(e.code!=='ENOENT')throw e;
      });
      if(stat){
        if(!stat.isFile()&&!stat.isSymbolicLink())throw Error('Expected file: '+f.path);
        await rename(f.path,join(f.dir,'old'));
        f.saved=true;
      }
      await rename(join(f.dir,'new'),f.path);
      f.installed=true;
    }
  } catch(error) {
    try {
      for(const f of staged.reverse()){
        if(f.installed)await rm(f.path,{force:true});
        if(f.saved)await rename(join(f.dir,'old'),f.path);
      }
    } catch (rollback) {
      cleanup=false;
      throw new AggregateError([error,rollback],'Output recovery failed. Retained backups in '+staged.map(f=>f.dir).join(', '),{cause:rollback});
    }
    throw error;
  } finally {
    if(cleanup)for(const f of staged)await rm(f.dir,{recursive:true,force:true});
  }
}
