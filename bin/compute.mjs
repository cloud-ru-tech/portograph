import { main } from '../dist/portograph.js';
process.exitCode=await main(process.argv.slice(2));
