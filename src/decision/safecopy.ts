import type { Direction,Document,Lexicon,Road } from '../contract/corpus.js';
import { document } from '../contract/corpus.js';
import type { Scope } from '../meaning/scope.js';
import { order,requireInput } from '../text/spans.js';
import type { Interval,Ledger,Outcome,Slice } from './timeline.js';
import { review } from './editorial.js';

interface Wording {
  road:Road;
  direction:Direction;
  vehicleNames:Map<string,string>;
}

function safeName(value:string) {
  return value.length>0 && !/[，,；;。.!！?？:\n\r]/u.test(value);
}

function terminology(dictionary:Lexicon,scope:Scope):Wording {
  const road=dictionary.roads.find(row=>row.id===scope.road);
  const direction=road?.directions.find(row=>row.id===scope.direction);
  requireInput(road&&direction,'scope','道路方向不存在');
  requireInput(safeName(road.name)&&safeName(direction.aliases[0]),'wording','名称含从句边界，无法自动写出可核对简讯');
  return {road,direction,vehicleNames:new Map(dictionary.vehicles.map(row=>[row.id,row.aliases[0]]))};
}

function textTime(instant:string,offset:number) {
  const shifted=new Date(Date.parse(instant)+offset*60000).toISOString();
  requireInput(shifted.endsWith(':00.000Z'),'range','可生成文案的边界须精确到分钟');
  return shifted.slice(0,16).replace('T',' ');
}

function lineText(lex:Wording,lane:number,vehicles:string[],slice:Slice,offset:number) {
  const subject=vehicles.map(id=>{
    const value=lex.vehicleNames.get(id);
    requireInput(value&&safeName(value),'wording','车型没有可用于自动核查的名称');
    return value;
  }).join('、');
  return lex.road.name+lex.direction.aliases[0]+'第'+lane+'车道'+subject+' '+
    textTime(slice.from,offset)+'至'+textTime(slice.to,offset)+' '+(slice.status==='open'?'允许通行':'禁止通行');
}

export function safeCopy(ledger:Ledger,scope:Scope,range:Interval,knownAt:string,offset:number) {
  const words=terminology(ledger.dictionary,scope);
  const coverage=ledger.coverage(scope,range,knownAt);
  const eligible=new Map<string,{lane:number;slice:Slice;vehicles:string[]}>();
  const unresolved:{lane:number;vehicle:string;from:string;to:string;status:Outcome;reason:string}[]=[];
  for(const row of coverage.outcomes) {
    for(const slice of row.slices) {
      if(slice.status!=='open'&&slice.status!=='closed') {
        unresolved.push({lane:row.cell.lane,vehicle:row.cell.vehicle,from:slice.from,to:slice.to,status:slice.status,reason:slice.reason});
        continue;
      }
      const key=[row.cell.lane,slice.from,slice.to,slice.status].join('/');
      const saved=eligible.get(key)??{lane:row.cell.lane,slice,vehicles:[]};
      saved.vehicles.push(row.cell.vehicle);
      eligible.set(key,saved);
    }
  }
  const lines=[...eligible.values()].sort((a,b)=>a.lane-b.lane||order(a.slice.from,b.slice.from)||order(a.slice.status,b.slice.status));
  requireInput(lines.length<=120,'wording','可陈述事实过多，请缩小待发布范围');
  const text=lines.map(row=>lineText(words,row.lane,row.vehicles.sort(order),row.slice,offset)).join('。\n');
  if(!text) return {scope,range,knownAt,document:null,ready:0,unresolved};
  const candidate:Document=document({id:'supported-copy',kind:'draft',channel:'editor',text,published:knownAt,offset,area:words.road.area});
  const checked=review(ledger,candidate,knownAt);
  requireInput(checked.release==='allowed'&&checked.extracted===lines.length,
    'wording','现有别名或区间无法准确重读，需人工撰写并核对');
  return {scope,range,knownAt,document:candidate,ready:lines.length,unresolved};
}
