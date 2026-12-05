import { instant,type Lexicon } from '../contract/corpus.js';
import { cellId,expandScope,type Cell,type Interval,type Ledger,type Outcome,type Slice } from '../decision/timeline.js';
import { id,integer,list,order,record,requireInput } from '../text/spans.js';

export interface IntervalLabel {
  id:string;
  cell:Cell;
  from:string;
  to:string;
  expected:Outcome;
  knownAt:string;
}

const outcomes=['open','closed','conflict','unknown'] as const;

export function intervalLabels(input:unknown,lexicon:Lexicon):IntervalLabel[] {
  const rows=list(input,'intervalLabels',1,2000).map((raw,i):IntervalLabel=>{
    const field='intervalLabels['+i+']';
    const r=record(raw,field);
    const cell={road:id(r.road,field+'.road'),direction:id(r.direction,field+'.direction'),
      lane:integer(r.lane,field+'.lane',1,16),vehicle:id(r.vehicle,field+'.vehicle')};
    expandScope({...cell,lanes:[cell.lane],vehicles:[cell.vehicle]},lexicon);
    const from=instant(r.from,field+'.from'),to=instant(r.to,field+'.to');
    requireInput(Date.parse(to)-Date.parse(from)>0&&Date.parse(to)-Date.parse(from)<=4*86400000,field,'区间过长或终点无效');
    requireInput(typeof r.expected==='string'&&outcomes.includes(r.expected as Outcome),field+'.expected','未知状态');
    return {id:id(r.id,field+'.id'),cell,from,to,knownAt:instant(r.knownAt,field+'.knownAt'),expected:r.expected as Outcome};
  });
  requireInput(new Set(rows.map(row=>row.id)).size===rows.length,'labels','测量编号重复');
  const groups=new Map<string,IntervalLabel[]>();
  for(const label of rows) {
    const key=cellId(label.cell)+'|'+label.knownAt;
    const current=groups.get(key)??[];
    current.push(label);
    groups.set(key,current);
  }
  for(const group of groups.values()) {
    group.sort((a,b)=>order(a.from,b.from));
    for(let i=1;i<group.length;i++) {
      requireInput(group[i].from>=group[i-1].to,'labels','同一码和已知时点的标注区间重叠');
    }
  }
  return rows.sort((a,b)=>order(a.id,b.id));
}

function duration(slice:Interval) {
  return Date.parse(slice.to)-Date.parse(slice.from);
}

type Matrix=Record<Outcome,Record<Outcome,number>>;

function matrix():Matrix {
  return Object.fromEntries(outcomes.map(expected=>[expected,
    Object.fromEntries(outcomes.map(actual=>[actual,0]))])) as Matrix;
}

function contribution(slice:Slice,label:IntervalLabel) {
  return {cell:cellId(label.cell),label:label.id,from:slice.from,to:slice.to,
    expected:label.expected,actual:slice.status,reason:slice.reason,knownAt:label.knownAt,
    support:slice.supporting,opposition:slice.opposing,evidencePending:slice.provisional};
}

export function intervalBenchmark(ledger:Ledger,labels:IntervalLabel[]) {
  const totals=matrix();
  const found=labels.map(label=>{
    const parts=ledger.slices(label.cell,label,label.knownAt);
    const checks=parts.map(slice=>{
      const elapsed=duration(slice);
      totals[label.expected][slice.status]+=elapsed;
      return {...contribution(slice,label),milliseconds:elapsed};
    });
    return {id:label.id,exact:checks.every(row=>row.expected===row.actual),parts:checks};
  });
  const matched=outcomes.reduce((value,key)=>value+totals[key][key],0);
  const possible=outcomes.reduce((value,key)=>value+outcomes.reduce((sum,k)=>sum+totals[key][k],0),0);
  const missed=outcomes.map(key=>{
    const total=outcomes.reduce((sum,k)=>sum+totals[key][k],0);
    const wrong=total-totals[key][key];
    return {expected:key,total,wrong,accuracy:total?totals[key][key]/total:null};
  });
  return {labelCount:labels.length,exact:found.filter(row=>row.exact).length,unit:'milliseconds',
    matched,possible,coverage:possible?matched/possible:null,totals,missed,found};
}

export function prioritizeErrors(result:ReturnType<typeof intervalBenchmark>,limit:number) {
  integer(limit,'limit',1,100);
  const mistakes=result.found.flatMap(row=>row.parts.filter(part=>part.expected!==part.actual));
  const scored=mistakes.sort((a,b)=>Number(b.actual==='open'&&b.expected==='closed')-
    Number(a.actual==='open'&&a.expected==='closed')||b.milliseconds-a.milliseconds||
    order(a.cell,b.cell)||order(a.from,b.from));
  return {mistakes:mistakes.length,ranked:scored.slice(0,limit)};
}
