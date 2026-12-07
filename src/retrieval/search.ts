import type { Document } from '../contract/corpus.js';
import { receivedAt } from '../contract/corpus.js';
import type { Claim } from '../meaning/extract.js';
import { clauses,integer,normalize,order,requireInput,type Span } from '../text/spans.js';
import { frequencies,importance,matchedSpan,queryTerms,rareTerms,terms,type Frequency } from './terms.js';

interface Row {
  document:Document;
  clause:number;
  raw:Span;
  normalized:string;
  counts:Map<string,Frequency>;
  size:number;
  claims:Claim[];
}

export interface SearchOptions {
  knownAt:string;
  limit:number;
  road?:string;
  direction?:string;
  onlyAssertions?:boolean;
}

function accepts(claim:Claim,options:SearchOptions) {
  return (!options.road||claim.scope.road===options.road)
    && (!options.direction||claim.scope.direction===options.direction)
    && (!options.onlyAssertions||claim.modality==='asserted');
}

function candidate(row:Row,options:SearchOptions) {
  if(receivedAt(row.document)>options.knownAt) return false;
  if(!options.road&&!options.direction&&!options.onlyAssertions) return true;
  return row.claims.some(item=>accepts(item,options));
}

function bestOrder(a:{score:number;published:string;document:string;clause:number},
                   b:{score:number;published:string;document:string;clause:number}) {
  return b.score-a.score || order(b.published,a.published) || order(a.document,b.document) || a.clause-b.clause;
}

export class TextIndex {
  private readonly rows:Row[]=[];
  private readonly reverse=new Map<string,number[]>();

  constructor(documents:Document[],claims:Claim[]) {
    const relations=new Map<string,Claim[]>();
    for(const claim of claims) {
      const id=claim.source+':'+claim.clause;
      const entries=relations.get(id)??[];
      entries.push(claim);
      relations.set(id,entries);
    }
    for(const document of documents) {
      const normal=normalize(document.text);
      for(const piece of clauses(normal)) {
        const raw=terms(normal,piece.from,piece.to);
        if(!raw.length) continue;
        const counts=frequencies(raw);
        const row={document,clause:piece.index,raw:piece.span,normalized:piece.text,counts,size:raw.length,
          claims:relations.get(document.id+':'+piece.index)??[]};
        const index=this.rows.push(row)-1;
        for(const key of counts.keys()) {
          const have=this.reverse.get(key)??[];
          have.push(index);
          this.reverse.set(key,have);
        }
        requireInput(index<=45000,'search','可索引短句过多，请缩小查询资料时间');
      }
    }
  }

  search(text:string,options:SearchOptions) {
    integer(options.limit,'limit',1,100);
    requireInput(text.length>0&&text.length<=140,'query','查询字数须在 1 至 140 之间');
    const query=queryTerms(text);
    requireInput(query.counts.size>0,'query','查询没有可索引词项');
    const eligible=new Set<number>();
    let sum=0;
    this.rows.forEach((row,i)=>{
      if(candidate(row,options)) {
        eligible.add(i);
        sum+=row.size;
      }
    });
    const size=eligible.size;
    const average=sum/Math.max(1,size);
    const counts=new Map<number,Set<string>>();
    const df=new Map<string,number>();
    for(const key of query.counts.keys()) {
      const found=(this.reverse.get(key)??[]).filter(index=>eligible.has(index));
      df.set(key,found.length);
      for(const index of found) {
        const words=counts.get(index)??new Set();
        words.add(key);
        counts.set(index,words);
      }
    }
    const matched=[...counts].map(([index,keys])=>{
      const item=this.rows[index];
      const pieces=[...keys].map(key=>{
        const occurrence=item.counts.get(key)!;
        return {key,occurrence,score:importance(key,occurrence.count,item.size,average,df.get(key)!,size,query.pairs.has(key))};
      });
      let score=pieces.reduce((sum,row)=>sum+row.score,0);
      const phrase=item.normalized.includes(query.text);
      if(phrase) score+=Math.min(2,query.counts.size*.16);
      return {document:item.document.id,published:item.document.published,clause:item.clause,raw:item.raw,
        matches:matchedSpan(pieces.map(row=>row.occurrence),18),score,phrase,
        terms:pieces.sort((a,b)=>b.score-a.score||order(a.key,b.key)).map(row=>({term:row.key,score:row.score})),
        claims:item.claims.filter(claim=>accepts(claim,options)).map(row=>row.id)};
    }).sort(bestOrder);
    return {query:query.text,eligible:size,hitCount:matched.length,knownAt:options.knownAt,results:matched.slice(0,options.limit)};
  }

  vocabulary(knownAt:string,limit:number) {
    integer(limit,'limit',1,60);
    const selected=this.rows.filter(row=>receivedAt(row.document)<=knownAt);
    const frequency=new Map<string,number>();
    for(const row of selected) {
      for(const key of row.counts.keys()) frequency.set(key,(frequency.get(key)??0)+1);
    }
    return {knownAt,clauses:selected.length,vocabulary:frequency.size,rare:rareTerms(frequency,limit)};
  }
}

