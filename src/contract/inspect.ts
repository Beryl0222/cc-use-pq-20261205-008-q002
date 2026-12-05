import type { Corpus } from './corpus.js';
import { order } from '../text/spans.js';

interface Channel {
  first:string;
  last:string;
  ids:string[];
  kinds:Set<string>;
  replacements:number;
  references:number;
}

export function catalogReport(input:Corpus) {
  const ids=new Map(input.documents.map(entry=>[entry.id,entry]));
  const channels=new Map<string,Channel>();
  const orphanLinks:{source:string;target:string;type:'citation'|'correction'}[]=[];
  for(const doc of input.documents) {
    const stats=channels.get(doc.channel)??{first:doc.published,last:doc.published,
      ids:[],kinds:new Set(),replacements:0,references:0};
    stats.first=stats.first<doc.published?stats.first:doc.published;
    stats.last=stats.last>doc.published?stats.last:doc.published;
    stats.ids.push(doc.id);
    stats.kinds.add(doc.kind);
    stats.replacements+=doc.supersedes.length;
    stats.references+=doc.refersTo.length;
    channels.set(doc.channel,stats);
    for(const target of doc.refersTo) {
      if(!ids.has(target)) orphanLinks.push({source:doc.id,target,type:'citation'});
    }
    for(const target of doc.supersedes) {
      if(!ids.has(target)) orphanLinks.push({source:doc.id,target,type:'correction'});
    }
  }
  const catalog=input.lexicon.roads.map(road=>({id:road.id,name:road.name,area:road.area,
    directions:road.directions.map(item=>({id:item.id,lanes:item.lanes,aliases:item.aliases})),
    vehicleClasses:input.lexicon.vehicles.length,
    availableHints:input.documents.filter(doc=>doc.roadHint===road.id || doc.area===road.area).map(doc=>doc.id)}));
  const byChannel=[...channels].sort(([a],[b])=>order(a,b)).map(([channel,row])=>({channel,
    ...row,kinds:[...row.kinds].sort(order),
    ids:row.ids.sort(order)}));
  return {documents:input.documents.length,catalog,byChannel,orphanLinks};
}
