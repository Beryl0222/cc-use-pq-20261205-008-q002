import type { Document } from '../contract/corpus.js';
import { order,requireInput } from '../text/spans.js';

export interface ReferenceIssue {
  doc:string;
  related:string;
  kind:'missing-source'|'future-source'|'unrelated-correction'|'stale-relay'|'missing-original'|'cycle';
}

export interface Origin {
  document:string;
  interpretation:'official'|'witness'|'relay'|'unverified';
  roots:string[];
  independent:string[];
  validParents:string[];
  replaces:string[];
  problems:ReferenceIssue[];
}

type Edges={refs:string[];corrections:string[];problems:ReferenceIssue[]};

function identity(doc:Document):string {
  return doc.kind+':'+doc.channel;
}

function rawEdges(doc:Document,all:Map<string,Document>):Edges {
  const problems:ReferenceIssue[]=[];
  const report=(kind:ReferenceIssue['kind'],related:string)=>problems.push({doc:doc.id,related,kind});
  function usable(ids:string[],replacement:boolean) {
    const output:string[]=[];
    for(const related of ids) {
      const other=all.get(related);
      if(!other) {
        report('missing-source',related);
        continue;
      }
      if(other.published>doc.published || (replacement && other.published===doc.published)){
        report('future-source',related);
        continue;
      }
      if(replacement && (doc.kind!=='authority' || identity(doc)!==identity(other))) {
        report('unrelated-correction',related);
        continue;
      }
      output.push(related);
    }
    return output;
  }
  const refs=usable(doc.refersTo,false);
  const corrections=usable(doc.supersedes,true);
  if(doc.kind==='relay'&&!refs.length) report('missing-original','');
  return {refs,corrections,problems};
}

export class OriginIndex {
  private readonly all:Map<string,Document>;
  private readonly relations:Map<string,Edges>;
  private readonly cached=new Map<string,Origin>();
  private readonly active=new Set<string>();
  private readonly cyclic=new Set<string>();

  constructor(readonly documents:Document[]) {
    this.all=new Map(documents.map(doc=>[doc.id,doc]));
    requireInput(this.all.size===documents.length,'origins','文档编号重复');
    this.relations=new Map(documents.map(doc=>[doc.id,rawEdges(doc,this.all)]));
    this.markCycles();
    documents.forEach(doc=>this.resolve(doc.id));
  }

  private markCycles() {
    const path:string[]=[];
    const complete=new Set<string>();
    const inPath=new Set<string>();
    const visit=(id:string)=>{
      if(inPath.has(id)) {
        path.slice(path.indexOf(id)).forEach(item=>this.cyclic.add(item));
        return;
      }
      if(complete.has(id)) return;
      inPath.add(id);
      path.push(id);
      for(const ref of this.relations.get(id)!.refs) visit(ref);
      path.pop();
      inPath.delete(id);
      complete.add(id);
    };
    this.documents.forEach(doc=>visit(doc.id));
  }

  resolve(id:string):Origin {
    const found=this.cached.get(id);
    if(found) return found;
    const doc=this.all.get(id);
    requireInput(doc,'origin','没有该来源 '+id);
    const edges=this.relations.get(id)!;
    if(this.cyclic.has(id)) {
      const value:Origin={document:id,interpretation:'unverified',roots:[],independent:[],
        validParents:[],replaces:[],problems:[...edges.problems,{doc:id,related:'',kind:'cycle'}]};
      this.cached.set(id,value);
      return value;
    }
    requireInput(!this.active.has(id),'origin','引用结构无法排序');
    this.active.add(id);
    const parents=edges.refs.map(ref=>this.resolve(ref));
    const usedParents=parents.filter(parent=>parent.roots.length>0);
    const depend=doc.kind==='relay' || doc.refersTo.length>0;
    const interpretation=doc.kind==='draft'?'unverified':depend?(usedParents.length?'relay':'unverified')
      :doc.kind==='authority'?'official':doc.kind==='observer'?'witness':'unverified';
    const roots=depend ? [...new Set(usedParents.flatMap(entry=>entry.roots))].sort(order)
      :interpretation==='unverified'?[]:[doc.id];
    const independent=[...new Set(roots.map(id=>identity(this.all.get(id)!)))].sort(order);
    const issues=[...edges.problems];
    for(const parent of parents) {
      if(!parent.roots.length) issues.push({doc:id,related:parent.document,kind:'stale-relay'});
    }
    const value:Origin={document:id,interpretation,roots,independent,validParents:usedParents.map(row=>row.document),
      replaces:interpretation==='official'?edges.corrections:[],problems:issues};
    this.active.delete(id);
    this.cached.set(id,value);
    return value;
  }

  replaces(newId:string,oldId:string):boolean {
    const known=new Set<string>();
    const pending=[...this.resolve(newId).replaces];
    for(let i=0;i<pending.length;i++) {
      const current=pending[i];
      if(current===oldId) return true;
      if(known.has(current)) continue;
      known.add(current);
      pending.push(...this.resolve(current).replaces);
    }
    return false;
  }

  ancestry(id:string) {
    const effective=this.resolve(id);
    const layers:{depth:number;items:Origin[]}[]=[];
    let next=[id],depth=0;
    const seen=new Set<string>();
    while(next.length) {
      const items=next.filter(key=>!seen.has(key)).sort(order).map(key=>this.resolve(key));
      if(!items.length) break;
      items.forEach(item=>seen.add(item.document));
      layers.push({depth:depth++,items});
      next=[...new Set(items.flatMap(item=>item.validParents))];
    }
    return {effective,layers};
  }

  report() {
    return this.documents.map(doc=>this.resolve(doc.id)).sort((a,b)=>order(a.document,b.document));
  }
}
