// Run by claims.test.ts in several processes at once: reserves one claim at the given time and prints the result.
import { ClaimStore } from '../source/services/claimStore';
import { limits, newRequest } from './support';

const [dbPath, startAt, wallet] = process.argv.slice(2);
const store = new ClaimStore(dbPath);
while (Date.now() < Number(startAt));
console.log(store.reserve(newRequest({ wallet }), limits, Date.now()).kind);
