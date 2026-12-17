import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { makeNetwork } from '../src/auto/index.js';
import { blockWork, detectBlocks } from '../src/auto/blocks.js';
import { bankedFabric } from '../src/auto/fabric.js';

const nodes={a:{},b:{},x:{},y:{}};
const links=[['a','x'],['a','y'],['b','x'],['b','y']];
const network=(data:object)=>makeNetwork(parse(JSON.stringify(data)));
const count=(data:object)=>detectBlocks(network(data)).ids.size;

it('requires a complete cut of at least two by two',()=>{
  expect(count({nodes,links})).toBe(4);
  expect(count({nodes,links:links.slice(1)})).toBe(0);
  expect(count({nodes:{...nodes,z:{}},links:['b','x','y','z'].map(v=>['a',v])})).toBe(0);
  expect(count({nodes,links:[...links.slice(1),['x','a']]})).toBe(4);
  expect(count({nodes:{...nodes,z:{}},links:[...links,['a','z'],['b','z']]})).toBe(6);
});

it('keeps successive complete tiers distinct',()=>{
  const net=network({nodes:{...nodes,c:{},d:{}},links:[...links,['x','c'],['x','d'],['y','c'],['y','d']]});
  expect(detectBlocks(net).blocks.map(b=>b.members.length)).toEqual([4,4]);
});

it('requires a closed side unless both groups are complete',()=>{
  const more={...nodes,z:{}},open=[...links,['a','z'],['z','x']];
  expect(count({nodes:more,links:open.slice(0,-1)})).toBe(4);
  expect(count({nodes:more,links:open})).toBe(0);
  const a={group:'u'},x={group:'v'},groups={u:{},v:{}};
  const grouped={a,b:a,x,y:x,z:{}};
  expect(count({groups,nodes:grouped,links:open})).toBe(4);
  expect(count({groups,nodes:{...grouped,k:a},links:open})).toBe(0);
});

it.each(['signal','flow','sync','dashed','dotted'])('excludes a block with one %s member',style=>{
  const net=network({nodes,links});
  net.links[0]!.class=style;
  expect(detectBlocks(net).ids.size).toBe(0);
});

it('excludes a label, a custom dash, a parallel cable or a shared terminal independently',()=>{
  expect(count({nodes,links:[['a','x',{label:'line'}],...links.slice(1)]})).toBe(0);
  const dashed=network({nodes,links});
  dashed.links[0]!.dash='3 3';
  expect(detectBlocks(dashed).ids.size).toBe(0);
  expect(count({nodes,links:[...links,['x','a']]})).toBe(0);
  const named={...nodes,a:['p','q']};
  const ports=(other:string)=>[['a.p','x'],[other,'y'],...links.slice(2)];
  expect(count({nodes:named,links:ports('a.q')})).toBe(4);
  expect(count({nodes:named,links:ports('a.p')})).toBe(0);
});

function fabric(hubs:number,leaves:number,hosts=leaves) {
  const row=(s:string,n:number)=>Array.from({length:n},(_,i)=>s+i);
  const a=row('a',hubs),b=row('b',leaves),c=row('c',hosts);
  return network({nodes:Object.fromEntries([...a,...b,...c].map(id=>[id,{}])),
    links:[...a.flatMap(u=>b.map(v=>[u,v])),...c.map((v,i)=>[b[i],v])]});
}

it('exempts only two full host banks with enough clean hubs',()=>{
  const net=fabric(4,12);
  const work=blockWork();
  expect(detectBlocks(net,work).ids.size).toBe(0);
  expect(work.banked).toBe(true);
  expect(detectBlocks(fabric(4,11)).ids.size).toBe(44);
  expect(detectBlocks(fabric(3,12)).ids.size).toBe(36);
  expect(detectBlocks(fabric(4,12,11)).ids.size).toBe(48);
  net.pins.push({...net.pins.find(p=>p.owner==='a0')!,id:'idle',active:false,kind:'named'});
  expect(bankedFabric(net)).toBe(false);
});

it('drops an incomplete catalogue at either setup or intersection cutoff',()=>{
  const big=blockWork(),cut=blockWork();
  expect(detectBlocks(fabric(34,34,0),big).ids.size).toBe(0);
  expect(big.sceneTooLarge).toBe(true);
  const net=fabric(16,16,0);
  net.links=net.links.filter(l=>l.id.split('~')[0]!.slice(1)!==l.id.split('~')[1]!.slice(1));
  expect(detectBlocks(net,cut).ids.size).toBe(0);
  expect(cut.scanExhausted).toBe(true);
});
