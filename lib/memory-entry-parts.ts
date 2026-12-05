import type {MemoryEntry} from './memory-types';
import type {SummarySegment} from './memory-event-meta';
export const memoryContentLimit=(type:MemoryEntry['type'])=>type==='core'?5000:3000;
/** Lossless local splitting. Prefer paragraphs, then complete sentences; never truncate. */
export function splitMemoryText(text:string,limit:number):string[]{
 const result:string[]=[];let rest=text;
 while(rest.length>limit){let cut=rest.lastIndexOf('\n\n',limit);if(cut<limit*.35)cut=rest.lastIndexOf('\n',limit);
 if(cut<limit*.35){cut=0;for(let i=limit-1;i>=Math.floor(limit*.35);i--)if(/[。！？.!?；;]/.test(rest[i])){cut=i+1;break;}}
 if(!cut)cut=limit;if(cut<rest.length&&/[\uD800-\uDBFF]/.test(rest[cut-1]))cut--;
 result.push(rest.slice(0,cut));rest=rest.slice(cut);
 }if(rest)result.push(rest);return result;
}
export function splitMemoryEntry(entry:MemoryEntry):MemoryEntry[]{
 const limit=memoryContentLimit(entry.type);if(entry.content.length<=limit)return [entry];
 const segments=Array.isArray(entry.metadata?.summarySegments)?entry.metadata.summarySegments as SummarySegment[]:undefined;
 const useSegments=segments?.length&&segments.map(s=>s.content).join("\n\n")===entry.content;
 const groups=useSegments?segments:[undefined];
 const chunks=groups.flatMap((segment,index)=>splitMemoryText(segment?segment.content+(index<groups.length-1?"\n\n":""):entry.content,limit).map(content=>({content,segment,index})));
 let hash=2166136261;for(let j=0;j<entry.content.length;j++)hash=Math.imul(hash^entry.content.charCodeAt(j),16777619);const operation=(hash>>>0).toString(36);
 const batch=String(entry.metadata?.summaryBatchId||entry.id);
 return chunks.map(({content,segment,index},i)=>{
  const metadata={...entry.metadata,summaryBatchId:batch,splitParentId:entry.id,splitPart:i,splitTotal:chunks.length};
  // Exact coverage is valid only when all fragments are actually recalled.
  const rawCoverage=segment?.rawCoverage||entry.metadata?.rawCoverage;
  const coverageGroup=segment?.rawCoverage?`${entry.id}:segment:${index}`:`${entry.id}:all`;
  const peers=segment?.rawCoverage?chunks.filter(c=>c.index===index):chunks,part=peers.findIndex(c=>c===chunks[i]);
  return {...entry,id:i===0?entry.id:`${entry.id}__split_${operation}_${i+1}`,content,embedding:undefined,metadata:{...metadata,
   rawCoverage:peers.length===1?rawCoverage:undefined,
   splitCoverage:peers.length>1?{group:coverageGroup,part,total:peers.length,rawCoverage}:undefined,
   summarySegments:segment?[{...segment,content}]:undefined,
   occurredFrom:segment?.occurredFrom||entry.metadata?.occurredFrom,occurredTo:segment?.occurredTo||entry.metadata?.occurredTo,
   summarizedEntryKeys:segment?.entryKeys||entry.metadata?.summarizedEntryKeys,
  }};
 });
}
