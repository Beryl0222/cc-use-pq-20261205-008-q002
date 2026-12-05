import { normalize,order,span,type Normalized,type Span } from '../text/spans.js';

export interface Term {
  key:string;
  at:Span;
  relative:number;
  kind:'character'|'word'|'pair';
}

interface Unit {
  text:string;
  from:number;
  to:number;
  kind:'word'|'han';
}

function units(text:string,start:number,end:number):Unit[] {
  const covered=text.slice(start,end);
  const collection:Unit[]=[];
  for(const match of covered.matchAll(/[a-z0-9]+(?:-[a-z0-9]+)*|\p{Script=Han}/gu)) {
    const from=start+match.index!;
    const term=match[0];
    collection.push({text:term,from,to:from+term.length,
      kind:/^[a-z0-9]/u.test(term)?'word':'han'});
  }
  return collection;
}

export function terms(doc:Normalized,start=0,end=doc.text.length):Term[] {
  const parts=units(doc.text,start,end);
  const result:Term[]=[];
  for(let i=0;i<parts.length;i++) {
    const item=parts[i];
    result.push({key:item.text,at:span(doc,item.from,item.to),relative:item.from-start,
      kind:item.kind==='word'?'word':'character'});
    const next=parts[i+1];
    if(item.kind==='han' && next?.kind==='han' && item.to===next.from) {
      result.push({key:item.text+next.text,at:span(doc,item.from,next.to),relative:item.from-start,kind:'pair'});
    }
  }
  return result;
}

export interface QueryTerms {
  counts:Map<string,number>;
  pairs:Set<string>;
  text:string;
}

export function queryTerms(raw:string):QueryTerms {
  const doc=normalize(raw);
  const keys=new Map<string,number>();
  const pairs=new Set<string>();
  for(const item of terms(doc)) {
    keys.set(item.key,(keys.get(item.key)??0)+1);
    if(item.kind==='pair') pairs.add(item.key);
  }
  return {counts:keys,pairs,text:doc.text.trim()};
}

export interface Frequency {
  count:number;
  snippets:Span[];
  kind:Term['kind'];
}

export function frequencies(items:Term[]) {
  const index=new Map<string,Frequency>();
  for(const item of items) {
    const seen=index.get(item.key)??{count:0,snippets:[],kind:item.kind};
    seen.count++;
    if(seen.snippets.length<6) seen.snippets.push(item.at);
    index.set(item.key,seen);
  }
  return index;
}

export function matchedSpan(items:Frequency[],limit:number) {
  const unique=new Map<string,Span>();
  for(const item of items) {
    for(const match of item.snippets) unique.set(match.start+':'+match.end,match);
  }
  return [...unique.values()].sort((a,b)=>a.start-b.start||b.end-a.end).slice(0,limit);
}

export function importance(key:string,count:number,size:number,average:number,frequency:number,total:number,pair:boolean) {
  const inverse=Math.log(1+(total-frequency+.5)/(frequency+.5));
  const proportion=size/Math.max(1,average);
  const scale=1.2*(.25+.75*proportion);
  const saturation=count*2.2/(count+scale);
  return inverse*saturation*(pair?1.35:.7);
}

export function grams(value:string) {
  const query=queryTerms(value);
  return [...query.counts].sort(([a],[b])=>order(a,b)).map(([term,count])=>({term,count,pair:query.pairs.has(term)}));
}

export function rareTerms(occurrences:Map<string,number>,limit:number) {
  return [...occurrences].sort(([a,n],[b,m])=>n-m||order(a,b)).slice(0,limit)
    .map(([term,documents])=>({term,documents}));
}
