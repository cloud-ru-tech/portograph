#!/usr/bin/env node
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args=process.argv.slice(2);
const json=args.includes('--diagnostics')&&args[args.indexOf('--diagnostics')+1]==='json';
const diagnostic=(code,message)=>process.stderr.write((json?
  JSON.stringify({kind:'diagnostic',severity:'error',code,message}):'portograph: '+message)+'\n');

if(args.length===1 && ['--version','-V'].includes(args[0])){
  console.log(JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version);
} else if (['layout','render','score','migrate'].includes(args[0])) {
  // A separate supervisor can interrupt both a blocked stdin and synchronous search.
  const index=args.indexOf('--deadline');
  const limit=index<0?Number(process.env.PORTOGRAPH_COMMAND_DEADLINE_MS??120000):Number(args[index+1])*1000;
  if(!(limit>0 && limit<=2147483000)){
    diagnostic('INVALID_DEADLINE','Expected a positive --deadline in seconds, up to 2147483.');
    process.exitCode=2;
  } else {
    const child=fork(new URL('./compute.mjs',import.meta.url),args,{env:{...process.env,PORTOGRAPH_SUPERVISED:'1'},stdio:['inherit','inherit','inherit','ipc']});
    const timer=setTimeout(()=>{
      process.exitCode=3;
      diagnostic('COMMAND_DEADLINE','Command exceeded '+limit+' ms');
      child.kill('SIGKILL');
    },limit);
    const stop=()=>child.kill('SIGTERM');
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
    child.once('message',message=>{
      if(message==='publish'){
        clearTimeout(timer);
        if(!process.exitCode) child.send('publish');
      }
    });
    child.once('error',error=>{
      clearTimeout(timer);
      diagnostic('PROCESSING_ERROR',error.message);
      process.exitCode=3;
    });
    child.once('exit',code=>{
      clearTimeout(timer);
      process.exitCode??=code??3;
    });
  }
} else {
  const {main}=await import('../dist/portograph.js');
  process.exitCode=await main(args);
}
