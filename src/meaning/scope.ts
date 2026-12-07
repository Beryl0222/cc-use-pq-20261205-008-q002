import type { Direction,Lexicon,Road } from '../contract/corpus.js';
import { literalOccurrences,order,span,type Clause,type Normalized,type Span } from '../text/spans.js';

export interface Scope {
  road:string;
  direction:string;
  lanes:number[]|null;
  vehicles:string[]|null;
}

interface Hit<T> {
  value:T;
  from:number;
  to:number;
  word:string;
}

export interface Place {
  road:Road;
  direction:Direction|null;
  lanes:number[]|null;
  vehicles:string[]|null;
  evidence:Span[];
  inheritedRoad:boolean;
  inheritedDirection:boolean;
  clause:number;
  paragraph:number;
}

export interface ScopeIssue {
  kind:'road-ambiguous'|'direction-ambiguous'|'lane-invalid'|'vehicle-ambiguous'|'lane-unspecified'|'scope-unset';
  alternatives:string[];
  evidence:Span;
}

const lanePattern=/(?:第\s*)?([0-9]{1,2}|[一二三四五六七八九十])(?:\s*(?:号|条))?\s*车道/gu;
const digits:Record<string,number>={一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};

function tokenBoundary(text:string,at:number,len:number,word:string) {
  if(!/^[a-z0-9-]+$/i.test(word)) return true;
  return !/[a-z0-9_-]/i.test(text[at-1]??'') && !/[a-z0-9_-]/i.test(text[at+len]??'');
}

function hits<T>(text:string,items:{value:T;aliases:string[]}[]):Hit<T>[] {
  const all=items.flatMap(({value,aliases})=>aliases.flatMap(word=>literalOccurrences(text,word)
    .filter(from=>tokenBoundary(text,from,word.length,word)).map(from=>({value,word,from,to:from+word.length}))));
  all.sort((a,b)=>(b.to-b.from)-(a.to-a.from) || a.from-b.from || order(a.word,b.word));
  const selected:Hit<T>[]=[];
  for(const candidate of all) {
    if(selected.some(saved=>saved.from<candidate.to && candidate.from<saved.to &&
      !(saved.from===candidate.from && saved.to===candidate.to && saved.value!==candidate.value))) continue;
    selected.push(candidate);
  }
  return selected.sort((a,b)=>a.from-b.from || a.to-b.to);
}

function hitEvidence(doc:Normalized,part:Clause,results:Hit<unknown>[]):Span[] {
  return results.map(result=>span(doc,part.from+result.from,part.from+result.to));
}

function chooseRoad(raw:Hit<Road>[], context:{area?:string;roadHint?:string}) {
  const candidates=[...new Map(raw.map(hit=>[hit.value.id,hit.value])).values()];
  if(candidates.length<=1) return candidates;
  const byArea=context.area ? candidates.filter(item=>item.area===context.area):candidates;
  const hint=context.roadHint ? byArea.filter(item=>item.id===context.roadHint):[];
  return hint.length===1 ? hint:byArea.length ? byArea:candidates;
}

export function scopeKey(s:Scope):string {
  return [s.road,s.direction,(s.lanes??['*']).join('+'),(s.vehicles??['*']).join('+')].join('/');
}

export interface ScopeResolution {
  options:{scope:Scope;evidence:Span[]}[];
  issue:ScopeIssue|null;
  context:Place|null;
}

function uniqueSpans(items:Span[]) {
  return [...new Map(items.map(row=>[row.start+':'+row.end,row])).values()].sort((a,b)=>a.start-b.start);
}

export function resolveScope(doc:Normalized,part:Clause,dictionary:Lexicon,
  context:{area?:string;roadHint?:string},previous:Place|null):ScopeResolution {
  const fail=(kind:ScopeIssue['kind'],alternatives:string[]=[]):ScopeResolution=>({
    options:[],issue:{kind,alternatives,evidence:part.span},context:null,
  });
  const direct=hits(part.text,dictionary.roads.map(value=>({value,aliases:value.aliases})));
  const distinctSlots=new Set(direct.map(item=>item.from+':'+item.to));
  if(distinctSlots.size>1 && new Set(direct.map(item=>item.value.id)).size>1) {
    return fail('road-ambiguous',[...new Set(direct.map(item=>item.value.id))].sort(order));
  }
  const choices=chooseRoad(direct,context);
  if(choices.length>1) return fail('road-ambiguous',choices.map(x=>x.id).sort(order));
  const near=previous && previous.paragraph===part.paragraph && part.index-previous.clause===1 ? previous:null;
  const oppositeMark=/另一侧|另一边|另一方向|对向|对面/u.test(part.text);
  const reconnect=/^(?:该段|上述路段|此处|其余|剩余|随后|仍|同一方向)/u.test(part.text)||oppositeMark;
  const road=choices[0]??(near && reconnect?near.road:undefined);
  if(!road) return fail('scope-unset',[]);
  const dirs=hits(part.text,road.directions.map(value=>({value,aliases:value.aliases})));
  const mentioned=[...new Map(dirs.map(hit=>[hit.value.id,hit.value])).values()];
  const both=/双向|两个方向|所有方向/u.test(part.text);
  if((both && mentioned.length) || mentioned.length>1) {
    return fail('direction-ambiguous',mentioned.map(row=>row.id));
  }
  const inherited=!choices.length && Boolean(near) && !both;
  let direction=mentioned[0]??(inherited?near!.direction:null);
  // 明确只说“另一侧/对向”时翻转到先行方向的唯一对向；道路、车道、车型仍按 sameScope 继承。
  if(inherited && oppositeMark && !mentioned.length && near?.direction) {
    const siblings=road.directions.filter(item=>item.id!==near.direction!.id);
    if(siblings.length!==1) return fail('direction-ambiguous',road.directions.map(row=>row.id));
    direction=siblings[0];
  }
  const sameScope=inherited && (!mentioned.length || mentioned[0].id===near!.direction?.id);
  const list=both ? road.directions:direction?[direction]:road.directions.length===1?road.directions:[];
  if(!list.length) return fail('direction-ambiguous',road.directions.map(row=>row.id));
  const explicit=[...part.text.matchAll(lanePattern)];
  const mentionedLaneNumbers=explicit.map(match=>digits[match[1]]??Number(match[1]));
  const vague=/单道|一条车道|部分车道|某条车道/u.test(part.text);
  const allLanes=/全幅|全车道|全部车道|道路全线/u.test(part.text);
  if((vague && !explicit.length) || (allLanes && explicit.length)) return fail('lane-unspecified');
  if(mentionedLaneNumbers.some(n=>list.some(dir=>!dir.lanes.includes(n)))) {
    return fail('lane-invalid',mentionedLaneNumbers.map(String));
  }
  const complement=/其余|剩余/u.test(part.text);
  if(complement && (!sameScope || !near!.lanes || explicit.length || allLanes)) return fail('lane-unspecified');
  const namedLanes=explicit.length ? [...new Set(mentionedLaneNumbers)].sort((a,b)=>a-b):null;
  const laneEvidence=explicit.map(m=>span(doc,part.from+m.index!,part.from+m.index!+m[0].length));
  const vehicleHits=hits(part.text,dictionary.vehicles.map(value=>({value,aliases:value.aliases})));
  const exclusion=/除[^.;]{0,28}(?:以外|外)|不含|仅限[^.;]{0,24}以外/u.test(part.text);
  const allVehicles=/所有车辆|不限车型|各类车辆/u.test(part.text);
  if(exclusion || (allVehicles && vehicleHits.length)) return fail('vehicle-ambiguous');
  const vehicles=vehicleHits.length ? [...new Set(vehicleHits.map(row=>row.value.id))].sort(order)
    : allVehicles ? null : sameScope ? near!.vehicles : null;
  const spans=uniqueSpans([
    ...hitEvidence(doc,part,direct),...hitEvidence(doc,part,dirs),...laneEvidence,
    ...hitEvidence(doc,part,vehicleHits),
    ...(inherited ? near!.evidence:[]),
  ]);
  const options=list.flatMap(dir=>{
    const lanes=complement ? dir.lanes.filter(n=>!near!.lanes!.includes(n))
      : namedLanes ?? (!allLanes && sameScope ? near!.lanes:null);
    if(lanes && !lanes.length) return [];
    return [{scope:{road:road.id,direction:dir.id,lanes,vehicles},evidence:spans}];
  });
  if(!options.length) return fail('lane-unspecified');
  return {options,issue:null,context:{road,direction,lanes:options[0].scope.lanes,vehicles,evidence:spans,
    inheritedRoad:inherited,inheritedDirection:inherited && !mentioned.length,clause:part.index,paragraph:part.paragraph}};
}
