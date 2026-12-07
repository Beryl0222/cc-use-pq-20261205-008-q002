import type { Document, Lexicon } from '../contract/corpus.js';
import { clauses,normalize,order,quoteRanges,span,type Normalized,type Span,type Clause } from '../text/spans.js';
import { resolveScope,scopeKey,type Place,type Scope } from './scope.js';
import { periodFor,type Period } from './time.js';

export type Motion='open'|'closed';
export type Modality='asserted'|'planned'|'quoted'|'uncertain';

export interface ThreadLink {
  /** 跨文档承接所选定的先行通告编号。 */
  antecedent:string;
  /** 先行通告中提供范围的声明编号。 */
  antecedentClaim:string;
  /** same=沿用原方向；opposite=只改方向（“另一侧/对向”），其余限定继承。 */
  transform:'same'|'opposite';
  /** 该声明在哪个时刻才可见：源文档与先行文档都入库后才能成立。 */
  dependsOn:string[];
}

export interface Claim {
  id:string;
  source:string;
  scope:Scope;
  state:Motion;
  modality:Modality;
  period:Period;
  clause:number;
  statement:Span;
  trigger:Span;
  scopeEvidence:Span[];
  /** 由跨文档承接解析补出的声明，记录其先行词链。 */
  thread?:ThreadLink;
}

export interface ExtractionIssue {
  source:string;
  clause:number;
  reason:string;
  text:Span;
  alternatives:string[];
}

export interface Extraction {
  source:string;
  clauses:number;
  claims:Claim[];
  issues:ExtractionIssue[];
}

export interface Trigger{
  from:number;
  to:number;
  state:Motion;
  length:number;
}

const patterns:{state:Motion;keys:string[]}[]=[
  {state:'closed',keys:['尚未恢复通行','尚未恢复','暂不开放','不得驶入','不予放行','不再放行','没有开放','仍未开放','不开放','未开放','禁止通行','禁止驶入',
    '未恢复通行','未恢复','不通行','暂停通行','仍然封闭','保持封闭','仍封闭','维持封闭','实施封闭','临时封闭','封闭']},
  {state:'open',keys:['解除交通管制','恢复单道通行','已恢复通行','已恢复开放','恢复通行','恢复开放','已放行',
    '允许通行','允许驶入','继续开放','正常通行','恢复单道','单道通行','保持开放','仍开放','放行','开放']},
];

export function triggers(value:string):Trigger[] {
  const all:Trigger[]=[];
  for(const group of patterns) {
    for(const word of group.keys) {
      for(let i=value.indexOf(word);i>=0;i=value.indexOf(word,i+word.length)) {
        if(word==='封闭'&&/(?:解除|并非|取消)$/u.test(value.slice(0,i))) continue;
        all.push({from:i,to:i+word.length,state:group.state,length:word.length});
      }
    }
  }
  all.sort((a,b)=>b.length-a.length || a.from-b.from || order(a.state,b.state));
  const kept:Trigger[]=[];
  for(const item of all) {
    if(!kept.some(row=>row.from<item.to && row.to>item.from)) kept.push(item);
  }
  return kept.sort((a,b)=>a.from-b.from);
}

export function mode(doc:Normalized,part:Clause,target:Trigger,source:Document):Modality {
  const absolute=part.from+target.from;
  if(quoteRanges(doc).some(q=>q.from<=absolute&&absolute<q.to)) return 'quoted';
  if(source.kind==='relay' && !source.refersTo.length) return 'quoted';
  const near=part.text.slice(Math.max(0,target.from-20),target.to+5);
  if(/传闻|未确认|不确定|无法证实|尚待确认|疑似|可能|或将|不能确认|如能|若可以|拟议/u.test(near)) return 'uncertain';
  if(/计划|将于|拟于|预计|预定|打算|拟在|暂定/u.test(near)) return 'planned';
  return 'asserted';
}

export function negated(part:Clause,target:Trigger):boolean {
  const before=part.text.slice(Math.max(0,target.from-28),target.from);
  if(/(?:并非|不是|误传|否认)(?:\s|已|经|即将|全面|已经)*$/u.test(before)) return true;
  if(/(?:不得以|不能认为|不能确认|未经证实)[^;]{0,20}$/u.test(before)) return true;
  return false;
}

export function signalConflict(marks:Trigger[],part:Clause):boolean {
  if(marks.length<2) return false;
  if(new Set(marks.map(row=>row.state)).size>1) return true;
  const last=marks.at(-1)!;
  const first=marks[0];
  if(first.to>=last.from) return false;
  const conjunction=part.text.slice(first.to,last.from);
  return /而|但是|不过|或者|改为|随后又/u.test(conjunction);
}

function issue(source:Document,part:Clause, reason:string,alternatives:string[]=[]):ExtractionIssue {
  return {source:source.id,clause:part.index,reason,text:part.span,alternatives};
}

export function extract(document:Document,lexicon:Lexicon):Extraction {
  const normal=normalize(document.text);
  const parts=clauses(normal);
  const claims:Claim[]=[];
  const issues:ExtractionIssue[]=[];
  let prior:Place|null=null;
  for(const part of parts) {
    const marks=triggers(part.text);
    if(!marks.length) continue;
    if(signalConflict(marks,part)) {
      issues.push(issue(document,part,'competing-predicates'));
      prior=null;
      continue;
    }
    const target=marks.at(-1)!;
    if(negated(part,target)) {
      issues.push(issue(document,part,'negated-assertion'));
      prior=null;
      continue;
    }
    const selected=resolveScope(normal,part,lexicon,document,prior);
    if(selected.issue) {
      issues.push(issue(document,part,selected.issue.kind,selected.issue.alternatives));
      prior=null;
      continue;
    }
    prior=selected.context;
    const timing=periodFor(normal,part,document,lexicon.maxDefaultHours);
    if(timing.issue) {
      issues.push(issue(document,part,timing.issue.reason));
      prior=null;
      continue;
    }
    const trigger=span(normal,part.from+target.from,part.from+target.to);
    const modality=mode(normal,part,target,document);
    for(const option of selected.options) {
      claims.push({id:document.id+':'+part.index+':'+scopeKey(option.scope),source:document.id,
        clause:part.index,state:target.state,modality,period:timing.period,scope:option.scope,
        trigger,statement:part.span,scopeEvidence:option.evidence});
    }
    if(modality!=='asserted') prior=null;
  }
  return {source:document.id,clauses:parts.length,claims,issues};
}
