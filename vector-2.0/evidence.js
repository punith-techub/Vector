export function evidence(g,q,ids,current){
 const scored=[...g.modules].map(m=>{
  let score=Number(m.file===current?.file)*4+Number(ids.some(id=>g.index.get(id)?.file===m.file))*3
  for(let w of q.toLowerCase().match(/[\w-]{4,}/g)||[])if(m.file.toLowerCase().includes(w)||m.lines.some(l=>l.toLowerCase().includes(w)))score++
  return {m,score}
 }).sort((a,b)=>b.score-a.score)
 const lines=[]
 if(current)lines.push('Selected '+current.name+' '+current.file+':'+current.line)
 for(let {m} of scored){
  const refs=[...g.edges,...g.imports].filter(e=>g.index.get(e.a)?.file===m.file)
  for(let e of refs)lines.push(m.file+':'+e.line+' '+g.index.get(e.a).name+' '+(g.imports.includes(e)?'imports':'calls')+' '+g.index.get(e.b).name)
  if(lines.length>65)break
 }
 for(let {m} of scored.slice(0,12)){
  let start=0
  let target=g.functions.find(f=>f.file===m.file&&q.toLowerCase().includes(f.name.toLowerCase()))
  if(target)start=Math.max(0,target.line-4)
  else if(m.file===current?.file)start=Math.max(0,current.line-12)
  m.lines.slice(start,start+42).forEach((l,i)=>{
   if(l.trim()&&!/^\s*#/.test(l)&&!/(password|api.key|secret|token|authorization|private.key)/i.test(l))lines.push(m.file+':'+(start+i+1)+' '+l.slice(0,180))
  })
 }
 return lines.join('\n').slice(0,13500)
}
