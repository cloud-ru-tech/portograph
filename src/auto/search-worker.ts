import { parentPort, workerData } from 'node:worker_threads';
import { searchFamily, type SearchJob } from './search.js';

// Only measured geometry and plain candidate records cross this boundary.
parentPort!.postMessage(searchFamily(workerData as SearchJob));
