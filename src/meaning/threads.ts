import type { Corpus, Document, Lexicon, Road, Direction } from '../contract/corpus.js';
import { receivedAt } from '../contract/corpus.js';
import { normalize, clauses, span, order, type Span, type Clause } from '../text/spans.js';
import { triggers, mode, negated, signalConflict, type Claim, type Trigger, type Extraction, type ExtractionIssue } from './extract.js';
import { scopeKey, type Scope } from './scope.js';
import { periodFor } from './time.js';

/**
 * 跨文档承接解析。
 *
 * 值班渠道里常有“详细通告 → 只写『上述路段另一侧暂未恢复』”的短消息。
 * 单文档抽取只能处理同一条文本内很近的承接；这里按接收顺序在同一渠道的
 * 既有通告之间寻找先行词：
 *  - 消息用 `continues` 明确声明补充对象时，以声明为准（晚入库的原文也可在
 *    入库后的新一版中消除歧义）；
 *  - 没有可用声明时，只在同渠道、先于本条入库的声明中寻找结构相容的先行词，
 *    绝不只因路名或时间接近就跨两起管制配对；
 *  - 「另一侧/对向」明确只改方向，路段（道路、车道）与车型一律继承先行
 *    声明的限定；
 *  - 若存在两个会改变通行决定的有效先行词，保留待核（continuation-ambiguous），
 *    不产出可入库的断言。
 */

export type ThreadMarkerKind = 'other-side' | 'above';
export type BindingStatus = 'bound' | 'ambiguous' | 'pending' | 'unresolved';
export type CandidateVia = 'declared' | 'channel-adjacent';
export type Transform = 'same' | 'opposite';

export interface ThreadCandidate {
  doc:string;
  clause:number;
  claim:string;
  channel:string;
  kind:Document['kind'];
  published:string;
  received:string;
  via:CandidateVia;
  transform:Transform;
  /** 先行声明本身的范围。 */
  antecedentScope:Scope;
  /** 按承接规则变换后、短句应继承的范围。 */
  scope:Scope;
  antecedentState:Claim['state'];
  antecedentModality:Claim['modality'];
  /** 同渠道接收序列中与短句的距离，越小越近（声明候选记 0）。 */
  distance:number;
  reasons:string[];
}

export interface ThreadBinding {
  source:string;
  clause:number;
  marker:ThreadMarkerKind;
  markerText:Span[];
  phrase:Span;
  status:BindingStatus;
  relation:CandidateVia|null;
  target:string|null;
  targetClaim:string|null;
  scope:Scope|null;
  state:Claim['state']|null;
  candidates:ThreadCandidate[];
  alternatives:string[];
  missingDeclared:string[];
  reason:string;
}

export interface ThreadAddition {
  source:string;
  clause:number;
  claims:Claim[];
  issues:ExtractionIssue[];
}

export interface ThreadResult {
  bindings:ThreadBinding[];
  additions:ThreadAddition[];
}

const MARKER_PATTERN=/另一侧|另一边|另一方向|对向车道|对向|对面车道|对面|上述路段|上述道路|上述通告|上述通知|上述消息|上述内容|上述|前述路段|前述|该路段|该段道路|该段|上一条通告|上一条通知|上一条|上面那条|上面的(?:通告|通知|消息|路段|公告)/gu;
const OTHER_SIDE=/另一侧|另一边|另一方向|对向|对面/u;

interface MarkerHit {
  kind:ThreadMarkerKind;
  matches:RegExpMatchArray[];
  spans:Span[];
}

function detectMarker(doc:Document,part:Clause):MarkerHit|null {
  const matches=[...part.text.matchAll(MARKER_PATTERN)];
  if(!matches.length) return null;
  const normal=normalize(doc.text);
  const spans=matches.map(match=>span(normal,part.from+(match.index??0),part.from+(match.index??0)+match[0].length));
  const joined=matches.map(match=>match[0]).join('');
  return {kind:OTHER_SIDE.test(joined)?'other-side':'above',matches,spans};
}

function oppositeScope(scope:Scope,lexicon:Lexicon):Scope|null {
  const road:Road|undefined=lexicon.roads.find(item=>item.id===scope.road);
  const current:Direction|undefined=road?.directions.find(item=>item.id===scope.direction);
  if(!road||!current) return null;
  const others=road.directions.filter(item=>item.id!==current.id);
  // 词典中一个方向的“另一侧”必须唯一；多于两个方向时不能擅自指定。
  if(others.length!==1) return null;
  return {road:scope.road,direction:others[0].id,
    lanes:scope.lanes?[...scope.lanes]:null,
    vehicles:scope.vehicles?[...scope.vehicles]:null};
}

function transformScope(scope:Scope,kind:ThreadMarkerKind,lexicon:Lexicon):Scope|null {
  if(kind==='other-side') return oppositeScope(scope,lexicon);
  return {road:scope.road,direction:scope.direction,
    lanes:scope.lanes?[...scope.lanes]:null,
    vehicles:scope.vehicles?[...scope.vehicles]:null};
}

function candidateKey(candidate:ThreadCandidate):string {
  return scopeKey(candidate.scope);
}

function sortedCandidates(items:ThreadCandidate[]):ThreadCandidate[] {
  return [...items].sort((a,b)=>
    order(a.via,b.via)===0
      ? (a.distance-b.distance) || order(a.received,b.received) || order(a.doc,b.doc) || order(a.claim,b.claim)
      : a.via==='declared'?-1:1);
}

export function resolveThreads(corpus:Corpus,extracted:Extraction[]):ThreadResult {
  const lexicon=corpus.lexicon;
  const docs=new Map(corpus.documents.map(doc=>[doc.id,doc]));
  const bySource=new Map(extracted.map(row=>[row.source,row]));
  // 同渠道按接收时刻（再按发布时刻、编号）排序，用于“相邻”距离。
  const channelOrder=new Map<string,string[]>();
  for(const doc of [...corpus.documents].sort((a,b)=>
    order(receivedAt(a),receivedAt(b))||order(a.published,b.published)||order(a.id,b.id))) {
    const list=channelOrder.get(doc.channel)??[];
    list.push(doc.id);
    channelOrder.set(doc.channel,list);
  }
  const bindings:ThreadBinding[]=[];
  const additions:ThreadAddition[]=[];

  for(const source of corpus.documents) {
    const reading=bySource.get(source.id);
    if(!reading) continue;
    const normal=normalize(source.text);
    const parts=clauses(normal);
    for(const part of parts) {
      const marker=detectMarker(source,part);
      if(!marker) continue;
      // 该短句在单文档抽取里已经得到范围声明（句内承接成功），不跨文档改写。
      if(reading.claims.some(claim=>claim.clause===part.index)) continue;
      // 只修补“有触发词但范围无法在句内确定”的待核短句。
      if(!reading.issues.some(issue=>issue.clause===part.index)) continue;

      const channelSequence=channelOrder.get(source.channel)??[source.id];
      const selfPosition=channelSequence.indexOf(source.id);
      const candidates:ThreadCandidate[]=[];
      const missingDeclared:string[]=[];
      const seenClaim=new Set<string>();
      // 显式链包括 continues（补充声明）与 refersTo（转发/转述所指的原始消息串）。
      const declaredLinks=[...new Set([...source.continues,...source.refersTo])];

      const pushCandidate=(antecedent:Document,claim:Claim,via:CandidateVia,declaredLabel?:string)=>{
        const dedupKey=claim.id+':'+marker.kind+':'+via+':'+(declaredLabel??'');
        if(seenClaim.has(dedupKey)) return;
        const scope=transformScope(claim.scope,marker.kind,lexicon);
        if(!scope) return;
        seenClaim.add(dedupKey);
        const position=channelSequence.indexOf(antecedent.id);
        const distance=via==='declared'?0:Math.max(1,selfPosition-position);
        const reasons:string[]=[];
        if(via==='declared') {
          reasons.push(declaredLabel==='refersTo'
            ? '转发短句通过 refersTo 指向原始消息串 '+antecedent.id
            : '消息显式声明补充 '+antecedent.id);
        } else reasons.push('同渠道先于本条入库的相邻通告 '+antecedent.id);
        if(marker.kind==='other-side') reasons.push('“另一侧”只改方向，继承道路、车道与车型限定');
        else reasons.push('明示承接上文路段，沿用原方向与限定');
        candidates.push({
          doc:antecedent.id,clause:claim.clause,claim:claim.id,channel:antecedent.channel,
          kind:antecedent.kind,published:antecedent.published,received:receivedAt(antecedent),
          via,transform:marker.kind==='other-side'?'opposite':'same',
          antecedentScope:claim.scope,scope,antecedentState:claim.state,
          antecedentModality:claim.modality,distance,reasons,
        });
      };

      // 1) 显式声明的补充/引用对象（即使较晚入库，也先登记为声明候选；可见性由查询时刻控制）。
      for(const targetId of declaredLinks) {
        const target=docs.get(targetId);
        if(!target) { missingDeclared.push(targetId); continue; }
        const label=source.continues.includes(targetId)?'continues':'refersTo';
        const targetReading=bySource.get(targetId);
        for(const claim of targetReading?.claims??[]) pushCandidate(target,claim,'declared',label);
      }

      // 2) 同渠道、先于本条接收的既有声明作为结构性候选（不用路名/时间最近做唯一裁决）。
      for(const other of corpus.documents) {
        if(other.channel!==source.channel || other.id===source.id) continue;
        if(receivedAt(other)>receivedAt(source)) continue;
        const otherReading=bySource.get(other.id);
        for(const claim of otherReading?.claims??[]) pushCandidate(other,claim,'channel-adjacent');
      }

      const groups=new Map<string,ThreadCandidate[]>();
      for(const candidate of sortedCandidates(candidates)) {
        const key=candidateKey(candidate);
        const group=groups.get(key)??[];
        group.push(candidate);
        groups.set(key,group);
      }
      const groupList=[...groups].map(([key,items])=>({key,items}))
        .sort((a,b)=>order(a.key,b.key));
      const declaredGroups=groupList.filter(group=>group.items.some(item=>item.via==='declared'));
      const allDeclaredMissing=declaredLinks.length>0 && missingDeclared.length===declaredLinks.length;

      const baseBinding:ThreadBinding={
        source:source.id,clause:part.index,marker:marker.kind,markerText:marker.spans,
        phrase:part.span,status:'unresolved',relation:null,target:null,targetClaim:null,
        scope:null,state:null,candidates:sortedCandidates(candidates),
        alternatives:[],missingDeclared:missingDeclared.sort(order),reason:'',
      };

      const marks=triggers(part.text);
      const conflict=marks.length>1 && signalConflict(marks,part);
      const target=marks.at(-1);
      // 否定或竞争谓词由单文档抽取保留原问题，跨文档承接不覆盖其语气判断。
      if(!target || conflict || negated(part,target)) continue;

      let binding:ThreadBinding;
      let addition:ThreadAddition;

      const issue=(reason:string,alternatives:string[]):ExtractionIssue=>
        ({source:source.id,clause:part.index,reason,text:part.span,alternatives:alternatives.sort(order)});

      if(!groupList.length) {
        binding={...baseBinding,status:'unresolved',
          reason:missingDeclared.length?'声明的先行通告均未入库，且同渠道没有可承接的范围':'没有找到结构相容的跨文档先行通告'};
        addition={source:source.id,clause:part.index,claims:[],
          issues:[issue('continuation-unresolved',missingDeclared.map(id=>'missing:'+id))]};
      } else if(declaredGroups.length===1 && !allDeclaredMissing) {
        const group=declaredGroups[0];
        const chosen=group.items.find(item=>item.via==='declared')??group.items[0];
        binding={...baseBinding,status:'bound',relation:'declared',target:chosen.doc,
          targetClaim:chosen.claim,scope:chosen.scope,state:target?.state??null,
          reason:'按显式补充声明接续 '+chosen.doc+'，'+(chosen.transform==='opposite'?'方向改为对向，其余限定继承':'沿用先行范围')};
        addition=buildAddition(source,part,normal,marker,target,chosen,lexicon);
      } else if(declaredGroups.length>1) {
        const alternatives=declaredGroups.map(group=>group.key);
        binding={...baseBinding,status:'ambiguous',relation:'declared',
          alternatives:[...alternatives,...missingDeclared.map(id=>'missing:'+id)],
          reason:'显式声明指向的通告给出多个不同承接范围，会改变通行决定，保留待核'};
        addition={source:source.id,clause:part.index,claims:[],
          issues:[issue('continuation-ambiguous',binding.alternatives)]};
      } else if(groupList.length>=2) {
        // 两个及以上有效先行词映射到不同范围：不做“最近原文”猜测。
        const alternatives=[...groupList.map(group=>group.key),
          ...missingDeclared.map(id=>'missing:'+id)];
        binding={...baseBinding,status:'ambiguous',
          alternatives:alternatives.sort(order),
          reason:'同渠道存在两个以上可承接的先行通告，继承后范围不同且会改变通行决定，保留待核'};
        addition={source:source.id,clause:part.index,claims:[],
          issues:[issue('continuation-ambiguous',binding.alternatives)]};
      } else if(allDeclaredMissing) {
        const group=groupList[0];
        binding={...baseBinding,status:'pending',
          alternatives:missingDeclared.map(id=>'missing:'+id),
          reason:'消息声明补充的原文尚未入库；现有同渠道候选虽唯一，仍以声明链为准待原文到达复核'};
        addition={source:source.id,clause:part.index,claims:[],
          issues:[issue('continuation-pending-source',binding.alternatives)]};
      } else {
        const group=groupList[0];
        const chosen=sortedCandidates(group.items)[0];
        binding={...baseBinding,status:'bound',relation:'channel-adjacent',target:chosen.doc,
          targetClaim:chosen.claim,scope:chosen.scope,state:target?.state??null,
          reason:'同渠道相邻通告 '+chosen.doc+' 是唯一结构相容的先行词，'+
            (chosen.transform==='opposite'?'“另一侧”翻转方向并继承车型、车道与路段限定':'沿用其范围')};
        addition=buildAddition(source,part,normal,marker,target,chosen,lexicon);
      }

      bindings.push(binding);
      additions.push(addition);
    }
  }
  return {bindings,additions};
}

function buildAddition(
  source:Document,part:Clause,normal:ReturnType<typeof normalize>,marker:MarkerHit,
  target:Trigger|undefined,chosen:ThreadCandidate,lexicon:Lexicon,
):ThreadAddition {
  const claims:Claim[]=[];
  const issues:ExtractionIssue[]=[];
  if(target) {
    const timing=periodFor(normal,part,source,lexicon.maxDefaultHours);
    if(timing.issue) {
      issues.push({source:source.id,clause:part.index,reason:timing.issue.reason,
        text:part.span,alternatives:[]});
    } else {
      const trigger=span(normal,part.from+target.from,part.from+target.to);
      const modality=mode(normal,part,target,source);
      claims.push({
        id:source.id+':'+part.index+':thread:'+scopeKey(chosen.scope),
        source:source.id,clause:part.index,scope:chosen.scope,state:target.state,
        modality,period:timing.period,statement:part.span,trigger,
        scopeEvidence:marker.spans,
        thread:{antecedent:chosen.doc,antecedentClaim:chosen.claim,
          transform:chosen.transform,dependsOn:[chosen.doc]},
      });
    }
  } else {
    issues.push({source:source.id,clause:part.index,reason:'continuation-without-predicate',
      text:part.span,alternatives:[]});
  }
  return {source:source.id,clause:part.index,claims,issues};
}

/** 把跨文档解析结果合并回逐文档抽取：替换该短句原先的句内范围失败问题。 */
export function applyThreadAdditions(extracted:Extraction[],result:ThreadResult):void {
  for(const addition of result.additions) {
    const row=extracted.find(item=>item.source===addition.source);
    if(!row) continue;
    row.issues=row.issues.filter(issue=>issue.clause!==addition.clause);
    row.claims.push(...addition.claims);
    row.issues.push(...addition.issues);
  }
}
