import { safeCopy } from './decision/safecopy.js';
import { catalogReport } from './contract/inspect.js';
import { supportingPassages } from './retrieval/sources.js';
import { TextIndex } from './retrieval/search.js';
import { evidenceRoutes,worklist } from './analysis/worklist.js';
import { extractionQuality,termCoverage } from './analysis/quality.js';
import { intervalBenchmark,intervalLabels,prioritizeErrors } from './analysis/interval-bench.js';
import { packet,renderPacket } from './evidence/packet.js';
import { aliasCatalog,nameEvidence } from './analysis/aliases.js';
import { lstatSync,readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { corpus,document,instant,receivedAt,type Corpus } from './contract/corpus.js';
import { compareDrafts,distinctFindingSummary,index,review } from './decision/editorial.js';
import { Archive,digest,canonical } from './evidence/archive.js';
import { conflictGroups,statusChanges,uncertainty } from './analysis/conflicts.js';
import { benchmark,documentAt,labels } from './analysis/bench.js';
import { compareWording,justify } from './analysis/wording.js';
import { replayFeed } from './analysis/replay.js';
import { id,integer,list,order,requireInput } from './text/spans.js';
import type { Scope } from './meaning/scope.js';

const table={
  search:'--data FILE --known UTC --term TEXT [--limit N --road ID --direction ID --asserted]',
  vocabulary:'--data FILE --known UTC [--limit N]',
  quality:'--data FILE',
  'term-coverage':'--data FILE',
  'check-periods':'--data FILE --labels FILE [--limit N]',
  packet:'--data FILE --draft FILE --known UTC [--section N --markdown]',
  worklist:'--data FILE --drafts FILE --known UTC',
  catalog:'--data FILE',
  passages:'--data FILE --known UTC --term TEXT [--limit N]',
  'safe-copy':'--data FILE --road ID --direction ID --from UTC --to UTC --known UTC [--lane N --vehicle ID --offset N]',
  extract:'--data FILE [--doc ID]',
  aliases:'--data FILE [--doc ID --term TEXT]',
  wording:'--data FILE --doc ID',
  explain:'--data FILE --claim ID',
  sources:'--data FILE --doc ID',
  known:'--data FILE --known UTC',
  survey:'--data FILE',
  threads:'--data FILE [--known UTC] [--doc ID]',
  'feed-replay':'--data FILE --from UTC --to UTC [--road ID --direction ID --lane N --vehicle ID]',
  range:'--data FILE --road ID --direction ID --from UTC --to UTC --known UTC [--lane N --vehicle ID]',
  conflicts:'--data FILE --road ID --direction ID --from UTC --to UTC --known UTC [--lane N --vehicle ID]',
  uncertainty:'--data FILE --road ID --from UTC --to UTC --known UTC',
  changes:'--data FILE --road ID --direction ID --from UTC --to UTC --before UTC --known UTC [--lane N --vehicle ID]',
  verify:'--data FILE --draft FILE --known UTC [--full]',
  compare:'--data FILE --draft FILE --other FILE --known UTC',
  rewrite:'--data FILE --draft FILE --other FILE',
  'check-labels':'--data FILE --labels FILE',
  save:'--data FILE --draft FILE --known UTC --archive DIR --name ID',
  read:'--archive DIR --name ID [--full]',
  replay:'--archive DIR --name ID [--data FILE]',
  list:'--archive DIR',
} as const;

/** 新承接能力的命令别名，方便不同入口调用同一套核对逻辑。 */
const commandAliases:Record<string,keyof typeof table>={
  thread:'threads',continuations:'threads',continuation:'threads','followups':'threads',
  feed:'feed-replay','replay-feed':'feed-replay',inbox:'feed-replay',
};

const str={type:'string'} as const;
const flags={
  data:str,doc:str,term:str,limit:str,drafts:str,section:str,asserted:{type:'boolean'},markdown:{type:'boolean'},claim:str,road:str,direction:str,vehicle:str,lane:str,from:str,to:str,known:str,
  offset:str,before:str,draft:str,other:str,labels:str,archive:str,name:str,full:{type:'boolean'},help:{type:'boolean'},
} as const;

type Key=keyof typeof flags;
type Inputs=Partial<Record<Key,string|boolean>>;

function json(path:string) {
  const file=lstatSync(path);
  requireInput(file.isFile()&&!file.isSymbolicLink()&&file.size<=4_200_000,'file','请输入普通 JSON 文件');
  return JSON.parse(readFileSync(path,'utf8')) as unknown;
}

class Command {
  constructor(readonly args:Inputs) {}

  need(key:Key) {
    const arg=this.args[key];
    requireInput(typeof arg==='string'&&arg.trim(),key,'缺少参数内容');
    return arg;
  }

  input() {
    return corpus(json(this.need('data')));
  }

  draft(key:'draft'|'other') {
    const draft=document(json(this.need(key)),key);
    requireInput(draft.kind==='draft',key,'应为待核对草稿');
    return draft;
  }

  doc(input:Corpus) {
    const found=input.documents.find(item=>item.id===this.need('doc'));
    requireInput(found,'doc','没有此采集文本');
    return found;
  }

  range() {
    const from=instant(this.need('from'),'from');
    const to=instant(this.need('to'),'to');
    const duration=Date.parse(to)-Date.parse(from);
    requireInput(duration>0&&duration<=4*86400000,'time','查询区间应大于零且不超过 4 天');
    return {from,to};
  }

  scope():Scope {
    const lanes=this.args.lane===undefined?null:[integer(Number(this.need('lane')),'lane',1,16)];
    const vehicles=this.args.vehicle===undefined?null:[id(this.need('vehicle'),'vehicle')];
    return {road:id(this.need('road'),'road'),direction:id(this.need('direction'),'direction'),lanes,vehicles};
  }

  known() {
    return instant(this.need('known'),'known');
  }

  archive() {
    return new Archive(this.need('archive'));
  }

  name() {
    return id(this.need('name'),'name');
  }
}

function help() {
  return {usage:'node dist/src/cli.js <命令> [选项]',commands:Object.keys(table),options:table};
}

export function execute(argv:string[]) {
  const parsed=parseArgs({args:argv,options:flags,strict:true,allowPositionals:true});
  if(!argv.length || parsed.values.help || parsed.positionals[0]==='help') return help();
  requireInput(parsed.positionals.length===1,'command','每次指定一项命令');
  const requested=parsed.positionals[0];
  const name=(commandAliases[requested]??requested) as keyof typeof table;
  requireInput(Object.hasOwn(table,name),'command','未知命令 '+requested);
  const accepted=new Set((table[name].match(/--[a-z]+/g)??[]).map(x=>x.slice(2)));
  for(const key of Object.keys(parsed.values)) requireInput(accepted.has(key),key,'该命令不接受此参数');
  const c=new Command(parsed.values);
  if(name==='list') return c.archive().list();
  if(name==='read') {
    const saved=c.archive().read(c.name());
    return {entry:saved.entry,report:parsed.values.full?saved.report:distinctFindingSummary(saved.report)};
  }
  if(name==='replay') return c.archive().replay(c.name(),c.args.data===undefined?undefined:c.input());
  const input=c.input();
  if(name==='save') return c.archive().save(c.name(),input,c.draft('draft'),c.known());
  if(name==='aliases') {
    requireInput(c.args.term===undefined || c.args.doc!==undefined,'term','查询名称需指定文档');
    return c.args.doc===undefined?aliasCatalog(input.lexicon):nameEvidence(c.doc(input),input.lexicon,typeof c.args.term==='string'?c.args.term:undefined);
  }
  if(name==='wording') return justify(c.doc(input),input.lexicon);
  if(name==='known') return documentAt(input,c.need('known'));
  if(name==='threads') {
    const at=c.args.known===undefined?undefined:c.known();
    const view=at===undefined?input:corpus({lexicon:input.lexicon,
      documents:input.documents.filter(doc=>receivedAt(doc)<=at)});
    const analysis=index(view);
    const docFilter=c.args.doc===undefined?undefined:c.doc(input).id;
    const bindings=docFilter===undefined?analysis.threads:analysis.threads.filter(row=>row.source===docFilter);
    const counts={bound:0,ambiguous:0,pending:0,unresolved:0};
    for(const binding of bindings) counts[binding.status]++;
    return {knownAt:at??null,counts,bindings};
  }
  if(name==='feed-replay') {
    const window=c.range();
    const scopes=c.args.road===undefined?undefined:[c.scope()];
    return replayFeed(input,window,scopes);
  }
  if(name==='rewrite') return compareWording(c.draft('draft'),c.draft('other'),input.lexicon);
  if(name==='check-labels') return benchmark(input,labels(json(c.need('labels')),input));
  if(name==='quality') return extractionQuality(input);
  if(name==='term-coverage') return termCoverage(input);
  if(name==='catalog') return catalogReport(input);
  const integerFlag=(key:Key,min:number,max:number,alt:number)=>c.args[key]===undefined?alt:integer(Number(c.need(key)),key,min,max);
  if(name==='passages') return supportingPassages(input,c.known(),c.need('term'),integerFlag('limit',1,100,20));
  const analysis=index(input);
  if(name==='safe-copy') return safeCopy(analysis.ledger,c.scope(),c.range(),c.known(),integerFlag('offset',-720,840,480));
  if(name==='search'||name==='vocabulary') {
    const index=new TextIndex(input.documents,analysis.claims);
    const at=c.known();
    if(name==='vocabulary') return index.vocabulary(at,integerFlag('limit',1,60,20));
    const road=c.args.road===undefined?undefined:id(c.need('road'),'road');
    const direction=c.args.direction===undefined?undefined:id(c.need('direction'),'direction');
    if(road||direction) requireInput(input.lexicon.roads.some(r=>(!road||r.id===road)&&
      (!direction||r.directions.some(d=>d.id===direction))),'search','道路与方向组合不存在');
    return index.search(c.need('term'),{knownAt:at,limit:integerFlag('limit',1,100,20),
      road,direction,onlyAssertions:c.args.asserted===true});
  }
  if(name==='check-periods') {
    const result=intervalBenchmark(analysis.ledger,intervalLabels(json(c.need('labels')),input.lexicon));
    return {...result,priority:prioritizeErrors(result,integerFlag('limit',1,100,20))};
  }
  if(name==='packet') {
    const draft=c.draft('draft');
    const value=packet(analysis.ledger,review(analysis.ledger,draft,c.known()),draft,
      c.args.section===undefined?undefined:integerFlag('section',0,1000,0));
    return c.args.markdown?renderPacket(value):value;
  }
  if(name==='worklist') {
    const at=c.known();
    const drafts=list(json(c.need('drafts')),'drafts',1,12).map(value=>document(value,'draft'));
    requireInput(drafts.every(draft=>draft.kind==='draft')&&new Set(drafts.map(draft=>draft.id)).size===drafts.length,
      'drafts','需要编号互不重复的草稿');
    const value=worklist(drafts.map(draft=>review(analysis.ledger,draft,at)));
    return {...value,origins:evidenceRoutes(analysis.ledger,value.items)};
  }
  if(name==='extract') return c.args.doc===undefined?analysis.extracted:
    analysis.extracted.find(item=>item.source===c.doc(input).id);
  if(name==='explain') return analysis.ledger.evidence(c.need('claim'));
  if(name==='sources') return analysis.ledger.origins.ancestry(c.doc(input).id);
  if(name==='survey') {
    const bySource=input.documents.map(document=>{
      const origin=analysis.ledger.origins.resolve(document.id);
      const result=analysis.extracted.find(row=>row.source===document.id)!;
      return {id:document.id,kind:document.kind,channel:document.channel,
        published:document.published,received:receivedAt(document),
        continuation:document.continues,
        interpretation:origin.interpretation,
        claims:result.claims.length,issues:result.issues.map(row=>row.reason).sort(order),problems:origin.problems};
    });
    return {hash:digest(canonical(input)),documents:bySource,claimCount:analysis.claims.length,
      issues:analysis.issues.length,threads:analysis.threads};
  }
  if(name==='range') return analysis.ledger.coverage(c.scope(),c.range(),c.known());
  if(name==='conflicts') return conflictGroups(analysis.ledger,c.scope(),c.range(),c.known());
  if(name==='uncertainty') return uncertainty(analysis.ledger,input.lexicon,c.range(),c.known(),c.need('road'));
  if(name==='changes') return statusChanges(analysis.ledger,c.scope(),c.range(),instant(c.need('before'),'before'),c.known());
  if(name==='compare') return compareDrafts(analysis.ledger,c.draft('draft'),c.draft('other'),c.known());
  const checked=review(analysis.ledger,c.draft('draft'),c.known());
  return c.args.full?checked:distinctFindingSummary(checked);
}

try {
  const value=execute(process.argv.slice(2));
  process.stdout.write(typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
} catch(error) {
  process.stderr.write((error instanceof Error ? error.message:String(error))+'\n');
  process.exitCode=1;
}
