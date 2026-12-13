import {expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {renderMain} from '../src/render/cli.js';
it('accepts --no-legend in each output format without changing other render arguments',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'portograf-legend-'));
  try {
    const input=join(dir,'input.yaml'),layout=join(dir,'layout.yaml');
    await writeFile(input,'portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, class: router}}');
    await writeFile(layout,'layout: 1\nnodes: {a: 1 1}\nlinks: {}');
    for(const ext of ['svg','drawio','png']) {
      const out=join(dir,`out.${ext}`),plain=join(dir,`plain.${ext}`);
      expect(await renderMain(['render',input,'--layout',layout,'-o',out])).toBe(0);
      expect(await renderMain(['render','--no-legend',input,'--layout',layout,'-o',plain])).toBe(0);
      const a=await readFile(out),b=await readFile(plain);
      if(ext==='png')expect(a.readUInt32BE(20)).toBeGreaterThan(b.readUInt32BE(20));
      else {expect(a.toString()).toContain(ext==='svg'?'class="legend"':'pg:legend:');expect(b.toString()).not.toContain(ext==='svg'?'class="legend"':'pg:legend:');}
    }
  } finally {await rm(dir,{recursive:true,force:true});}
});
