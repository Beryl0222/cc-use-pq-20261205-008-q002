import type { Document,Lexicon } from '../contract/corpus.js';
import { receivedAt } from '../contract/corpus.js';
import type { Claim,Motion } from '../meaning/extract.js';
import type { Scope } from '../meaning/scope.js';
import { contains,intersect } from '../meaning/time.js';
import { OriginIndex } from '../evidence/origin.js';
import { order,requireInput } from '../text/spans.js';

export interface Cell {
  road:string;
  direction:string;
  lane:number;
  vehicle:string;
}

export interface Interval {
  from:string;
  to:string;
}

export type Outcome='open'|'closed'|'conflict'|'unknown';

export interface Slice extends Interval {
  status:Outcome;
  reason:'official'|'independent-witnesses'|'disagreement'|'no-affirmed-evidence'|'single-witness';
  supporting:string[];
  opposing:string[];
  superseded:string[];
  provisional:string[];
  roots:string[];
}

interface Entry {
  claim:Claim;
  origin:'official'|'witness'|'relay'|'unverified';
  roots:string[];
  independent:string[];
}

export function cellId(value:Cell):string {
  return [value.road,value.direction,value.lane,value.vehicle].join('/');
}

export function expandScope(scope:Scope,dictionary:Lexicon):Cell[] {
  const route=dictionary.roads.find(road=>road.id===scope.road);
  const direction=route?.directions.find(dir=>dir.id===scope.direction);
  requireInput(direction,'direction','道路或方向未登记');
  const lanes=scope.lanes??direction.lanes;
  const vehicles=scope.vehicles??dictionary.vehicles.map(row=>row.id);
  requireInput(lanes.every(n=>direction.lanes.includes(n)),'lane','道路不存在该车道');
  requireInput(vehicles.every(x=>dictionary.vehicles.some(row=>row.id===x)),'vehicle','车型未登记');
  return lanes.flatMap(lane=>vehicles.map(vehicle=>({road:scope.road,direction:scope.direction,lane,vehicle})));
}

function distinct(values:string[]):string[] {
  return [...new Set(values)].sort(order);
}

function withState(values:Entry[],status:Motion) {
  return values.filter(item=>item.claim.state===status);
}

function ids(entries:Entry[]) {
  return distinct(entries.map(row=>row.claim.id));
}

function choose(visible:Entry[], at:string, index:OriginIndex):Omit<Slice,keyof Interval> {
  const active=visible.filter(entry=>contains(entry.claim.period,at));
  const asserted=active.filter(entry=>entry.claim.modality==='asserted' && (entry.origin==='official'||entry.origin==='witness'));
  const updated=asserted.filter(row=>asserted.some(other=>other!==row && index.replaces(other.claim.source,row.claim.source)));
  const current=asserted.filter(row=>!updated.includes(row));
  const official=current.filter(row=>row.origin==='official');
  const witnesses=current.filter(row=>row.origin==='witness');
  const provisional=ids(active.filter(row=>!asserted.includes(row)));
  const superseded=ids(updated);
  const considered=official.length?official:witnesses;
  const opened=withState(considered,'open'),closed=withState(considered,'closed');
  const roots=distinct(considered.flatMap(row=>row.roots));
  const base={superseded,provisional,roots};
  if(opened.length && closed.length) {
    return {...base,status:'conflict',reason:'disagreement',supporting:ids(opened),opposing:ids(closed)};
  }
  if(official.length) {
    const state=official[0].claim.state;
    const opposite=withState(witnesses,state==='open'?'closed':'open');
    return {...base,status:state,reason:'official',supporting:ids(official),opposing:ids(opposite)};
  }
  if(witnesses.length) {
    const independent=distinct(witnesses.flatMap(row=>row.independent));
    const enough=independent.length>=2;
    return {...base,status:enough?witnesses[0].claim.state:'unknown',
      reason:enough?'independent-witnesses':'single-witness',supporting:ids(witnesses),opposing:[]};
  }
  return {...base,status:'unknown',reason:'no-affirmed-evidence',supporting:[],opposing:[]};
}

function sameSlice(a:Slice,b:Slice) {
  return a.status===b.status && a.reason===b.reason
    && a.supporting.join('|')===b.supporting.join('|') && a.opposing.join('|')===b.opposing.join('|')
    && a.provisional.join('|')===b.provisional.join('|') && a.superseded.join('|')===b.superseded.join('|');
}

export class Ledger {
  private readonly entries = new Map<string,Entry[]>();
  private readonly docs:Map<string,Document>;
  readonly origins:OriginIndex;
  readonly byClaim:ReadonlyMap<string,Claim>;

  constructor(readonly dictionary:Lexicon,documents:Document[], readonly claims:Claim[]) {
    this.docs=new Map(documents.map(row=>[row.id,row]));
    this.origins=new OriginIndex(documents);
    this.byClaim=new Map(claims.map(claim=>[claim.id,claim]));
    requireInput(this.byClaim.size===claims.length,'claim','语义声明编号重复');
    let indexed=0;
    for(const claim of claims) {
      const source=this.origins.resolve(claim.source);
      const entry={claim,origin:source.interpretation,roots:source.roots,independent:source.independent};
      for(const cell of expandScope(claim.scope,dictionary)) {
        const id=cellId(cell), current=this.entries.get(id)??[];
        current.push(entry);
        this.entries.set(id,current);
        indexed++;
        requireInput(indexed<=180000,'claims','合计范围过大，请缩小本次复查地区或日期');
      }
    }
  }

  /** 该声明在 knownAt 时刻是否已进入核对台：源文档已接收，且跨文档承接的先行原文也已接收。 */
  private visible(row:Entry,knownAt:string):boolean {
    const source=this.docs.get(row.claim.source)!;
    if(receivedAt(source)>knownAt) return false;
    return (row.claim.thread?.dependsOn??[]).every(id=>{
      const dependency=this.docs.get(id);
      return Boolean(dependency)&&receivedAt(dependency!)<=knownAt;
    });
  }

  slices(cell:Cell,range:Interval,knownAt:string):Slice[] {
    requireInput(range.from<range.to,'time','查询时间必须递增');
    const known=(this.entries.get(cellId(cell))??[]).filter(row=>this.visible(row,knownAt)
      && intersect(row.claim.period,range));
    if(!known.length) return [{...range,...choose([],range.from,this.origins)}];
    const markers=new Set([range.from,range.to]);
    for(const item of known) {
      const cut=intersect(item.claim.period,range)!;
      markers.add(cut.from);
      markers.add(cut.to);
    }
    const boundary=[...markers].sort(order);
    const out:Slice[]=[];
    for(let i=0;i<boundary.length-1;i++) {
      const from=boundary[i],to=boundary[i+1];
      const next={from,to,...choose(known,from,this.origins)};
      const previous=out.at(-1);
      if(previous && sameSlice(previous,next)) previous.to=to;
      else out.push(next);
    }
    return out;
  }

  coverage(scope:Scope,range:Interval,knownAt:string) {
    const outcomes=expandScope(scope,this.dictionary).map(cell=>({cell,slices:this.slices(cell,range,knownAt)}));
    const milliseconds:Record<Outcome,number>={open:0,closed:0,conflict:0,unknown:0};
    const count:Record<Outcome,number>={open:0,closed:0,conflict:0,unknown:0};
    for(const row of outcomes) {
      for(const part of row.slices) {
        milliseconds[part.status]+=Date.parse(part.to)-Date.parse(part.from);
        count[part.status]++;
      }
    }
    return {scope,range,knownAt,outcomes,count,milliseconds};
  }

  evidence(id:string):{
    claim:Claim;
    source:{id:string;channel:string;published:string;received:string;kind:Document['kind']};
    origins:ReturnType<OriginIndex['ancestry']>;
    thread:{link:NonNullable<Claim['thread']>;antecedent:ReturnType<Ledger['evidence']>|null}|null;
  } {
    const claim=this.byClaim.get(id);
    requireInput(claim,'claim','找不到该声明 '+id);
    const source=this.docs.get(claim.source)!;
    const thread=claim.thread?{link:claim.thread,antecedent:this.byClaim.has(claim.thread.antecedentClaim)
      ?this.evidence(claim.thread.antecedentClaim):null}:null;
    return {claim,source:{id:source.id,channel:source.channel,published:source.published,
      received:receivedAt(source),kind:source.kind},origins:this.origins.ancestry(source.id),thread};
  }
}
