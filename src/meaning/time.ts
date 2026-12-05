import type { Document } from '../contract/corpus.js';
import { span,type Span,type Clause,type Normalized } from '../text/spans.js';

const min=60000;
const hour=60*min;
const day=24*hour;

export interface Period {
  from:string;
  to:string;
  mode:'explicit'|'default';
  evidence:Span[];
}

export interface TimeIssue {
  reason:'invalid-time'|'ambiguous-time'|'unsupported-relative-time';
  evidence:Span;
}

export type TimeResolution={period:Period;issue:null}|{period:null;issue:TimeIssue};

interface Clock {
  source:string;
  from:number;
  to:number;
  hour:number;
  minute:number;
  prefix:string;
  date:string|null;
}

const clockPattern=/(?:(今天|今日|明天|明日|昨日|昨天|今夜|今晚)\s*|((?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}月[0-9]{1,2}日))\s*)?(?:([0-9]{1,2})\s*:\s*([0-9]{2})|([0-9]{1,2})(?:时|点)(?:([0-9]{1,2})分|半)?)/gu;
const durationPattern=/(?:未来|随后|接下来|持续)?\s*([0-9]{1,2})\s*(小时|分钟)\s*(?:内|后)?/gu;

function clocks(text:string):Clock[] {
  return [...text.matchAll(clockPattern)].map(match=>({
    source:match[0],
    from:match.index!,
    to:match.index!+match[0].length,
    hour:Number(match[3]??match[5]),
    minute:match[0].endsWith('半')?30:Number(match[4]??match[6]??0),
    prefix:match[1]??'',
    date:match[2]??null,
  }));
}

function datePart(clock:Clock,localDay:number):number|null {
  if(clock.date?.includes('-')) {
    const parse=Date.parse(clock.date+'T00:00:00.000Z');
    return Number.isFinite(parse)&&new Date(parse).toISOString().slice(0,10)===clock.date?parse:null;
  }
  if(clock.date) {
    const parts=clock.date.match(/^(\d+)月(\d+)日$/u);
    if(!parts) return null;
    const month=Number(parts[1]),date=Number(parts[2]);
    const year=new Date(localDay).getUTCFullYear();
    const packed=Date.UTC(year,month-1,date);
    const result=new Date(packed);
    return result.getUTCMonth()===month-1&&result.getUTCDate()===date?packed:null;
  }
  if(['明天','明日'].includes(clock.prefix)) return localDay+day;
  if(['昨日','昨天'].includes(clock.prefix)) return localDay-day;
  return localDay;
}

function value(clock:Clock,localDay:number,offset:number):number|null {
  if(clock.hour>24 || clock.minute>59 || (clock.hour===24&&clock.minute!==0) ||
    (['今夜','今晚'].includes(clock.prefix)&&clock.hour<17)) return null;
  const calculated=datePart(clock,localDay);
  return calculated===null ? null:calculated+clock.hour*hour+clock.minute*min-offset*min;
}

const unresolved=/不定期|至另行通知|另行通知为止|稍后|待通知|近期|下周|上周|凌晨(?![0-9])|今晚(?![0-9])|夜间(?![0-9])|傍晚(?![0-9])|暂定/u;

export function periodFor(doc:Normalized,part:Clause,source:Document,defaultHours:number):TimeResolution {
  const fail=(reason:TimeIssue['reason']):TimeResolution=>({period:null,issue:{reason,evidence:part.span}});
  const published=Date.parse(source.published);
  const localDay=Math.floor((published+source.offset*min)/day)*day;
  const found=clocks(part.text);
  if(found.length>2) return fail('ambiguous-time');
  const durations=[...part.text.matchAll(durationPattern)];
  const evidence=found.map(clock=>span(doc,part.from+clock.from,part.from+clock.to));
  let start=published,end=published+defaultHours*hour,mode:Period['mode']='default';
  if(found.length===2) {
    const [first,second]=found;
    const between=part.text.slice(first.to,second.from);
    if(!/^\s*(?:至|到|—|–|-|~)\s*$/u.test(between) || durations.length) return fail('ambiguous-time');
    const a=value(first,localDay,source.offset);
    if(a===null) return fail('invalid-time');
    const firstDate=datePart(first,localDay)!;
    const b=value(second,second.date||second.prefix?localDay:firstDate,source.offset);
    if(b===null) return fail('invalid-time');
    if(b<=a && !second.prefix && !second.date) return fail('ambiguous-time');
    start=a;
    end=b;
    mode='explicit';
  } else if(found.length===1) {
    const only=found[0];
    const evaluated=value(only,localDay,source.offset);
    if(evaluated===null) return fail('invalid-time');
    const before=part.text.slice(0,only.from);
    const after=part.text.slice(only.to);
    const until=/(?:截至|直到|至|到)\s*$/u.test(before) || /^\s*(?:前|止)/u.test(after);
    const begun=/^\s*(?:起|开始|后|即)/u.test(after) || /(?:自|从)\s*$/u.test(before);
    if(until && begun) return fail('ambiguous-time');
    if(until) end=evaluated;
    else {
      start=evaluated;
      end=start+defaultHours*hour;
    }
    mode='explicit';
  }
  if(durations.length) {
    if(durations.length!==1 || found.length===2 || /小时后|分钟后/u.test(durations[0][0])) return fail('ambiguous-time');
    const entry=durations[0], millis=Number(entry[1])*(entry[2]==='小时'?hour:min);
    if(!millis) return fail('invalid-time');
    end=start+millis;
    evidence.push(span(doc,part.from+entry.index!,part.from+entry.index!+entry[0].length));
    mode='explicit';
  }
  if(unresolved.test(part.text) || (!found.length && /明天|明日|昨日|昨天|次日|上午|下午|傍晚|凌晨/u.test(part.text))) {
    return fail('unsupported-relative-time');
  }
  if(end<=start || end-start>96*hour) return fail('invalid-time');
  return {period:{from:new Date(start).toISOString(),to:new Date(end).toISOString(),mode,evidence},issue:null};
}

export function intersect(a:Pick<Period,'from'|'to'>,b:Pick<Period,'from'|'to'>) {
  const from=a.from>b.from?a.from:b.from;
  const to=a.to<b.to?a.to:b.to;
  return from<to?{from,to}:null;
}

export function contains(range:{from:string;to:string},moment:string):boolean {
  return range.from<=moment && moment<range.to;
}
