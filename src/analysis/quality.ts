import type { Corpus,Document } from '../contract/corpus.js';
import { index } from '../decision/editorial.js';
import { order } from '../text/spans.js';
import { validReferences } from './wording.js';
import type { Claim,ExtractionIssue } from '../meaning/extract.js';

export interface SourceProfile {
  id:string;
  channel:string;
  clauses:number;
  assertions:number;
  plans:number;
  unconfirmed:number;
  issues:Record<string,number>;
  citationsBad:string[];
  extractedScopes:number;
}

function measurements(doc:Document,rows:Claim[],issues:ExtractionIssue[],clauses:number):SourceProfile {
  const why:Record<string,number>={};
  for(const row of issues) why[row.reason]=(why[row.reason]??0)+1;
  return {id:doc.id,channel:doc.channel,clauses,
    assertions:rows.filter(row=>row.modality==='asserted').length,
    plans:rows.filter(row=>row.modality==='planned').length,
    unconfirmed:rows.filter(row=>row.modality==='uncertain'||row.modality==='quoted').length,
    issues:why,citationsBad:rows.filter(row=>!validReferences(doc,row)).map(row=>row.id),
    extractedScopes:new Set(rows.map(row=>[row.scope.road,row.scope.direction].join('/'))).size};
}

export function extractionQuality(input:Corpus) {
  const analysis=index(input);
  const docs=new Map(input.documents.map(row=>[row.id,row]));
  const results=analysis.extracted.map(row=>measurements(docs.get(row.source)!,row.claims,row.issues,row.clauses));
  const channels=new Map<string,{assertions:number;plans:number;observed:number;unconfirmed:number;issues:number;documents:string[]}>();
  for(const row of results) {
    const prev=channels.get(row.channel)??{assertions:0,plans:0,observed:0,unconfirmed:0,issues:0,documents:[]};
    prev.assertions+=row.assertions;
    prev.plans+=row.plans;
    prev.observed+=row.clauses;
    prev.unconfirmed+=row.unconfirmed;
    prev.issues+=Object.values(row.issues).reduce((sum,n)=>sum+n,0);
    prev.documents.push(row.id);
    channels.set(row.channel,prev);
  }
  return {records:results,
    sourceProblems:analysis.ledger.origins.report().flatMap(row=>row.problems),
    channels:[...channels].sort(([a],[b])=>order(a,b)).map(([channel,row])=>({channel,...row,
      extractionIssueShare:row.observed?row.issues/row.observed:0}))};
}

function summarizeEvidence(claim:Claim,input:Corpus) {
  const found=input.documents.find(doc=>doc.id===claim.source)!;
  const duration=(Date.parse(claim.period.to)-Date.parse(claim.period.from))/60000;
  return {source:claim.source,clause:claim.clause,kind:found.kind,state:claim.state,
    mode:claim.period.mode,minutes:duration,id:claim.id,road:claim.scope.road,
    direction:claim.scope.direction,lanes:claim.scope.lanes,vehicles:claim.scope.vehicles};
}

export function termCoverage(input:Corpus) {
  const analysis=index(input);
  const rows=analysis.claims.map(claim=>summarizeEvidence(claim,input));
  const groups=input.lexicon.roads.flatMap(road=>road.directions.map(direction=>{
    const matching=rows.filter(row=>row.road===road.id&&row.direction===direction.id);
    return {road:road.id,direction:direction.id,claims:matching.length,
      scopedLanes:matching.filter(row=>row.lanes!==null).length,scopedVehicles:matching.filter(row=>row.vehicles!==null).length,
      explicitTimes:matching.filter(row=>row.mode==='explicit').length,
      officialSources:[...new Set(matching.filter(row=>row.kind==='authority').map(row=>row.source))].sort(order)};
  }));
  return {groups,rows};
}
