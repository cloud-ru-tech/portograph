import { rmSync } from 'node:fs';
// Never ship artifacts left by a previous version of the pipeline.
rmSync(new URL('../dist/',import.meta.url), {recursive:true,force:true});
