import {parser} from '@lezer/python'
const kids=n=>{let a=[];for(let c=n.firstChild;c;c=c.nextSibling)a.push(c);return a}
export const languages={python:{extension:'.py',parser}}
export function analyze(files,language=languages.python){
 const modules=[],functions=[],calls=[],imports=[],systems=[],warnings=[]
 for(let [file,src] of Object.entries(files)){
  const lines=src.split('\n'), pos=[0]
  lines.forEach(l=>pos.push(pos.at(-1)+l.length+1))
  function line(n){let a=0,b=pos.length;while(a+1<b){let i=(a+b)>>1;if(pos[i]<=n.from)a=i;else b=i}return a+1}
  const str=n=>src.slice(n.from,n.to), name=file.split('/').pop().slice(0,-3)
  let m={file,id:file,name,lines,line:1,bindings:new Map(),type:/@(app|router)\./.test(src)?'API':/storage|repo|models/.test(file)?'Storage':'Service'}
  m.lineOf=line
  modules.push(m)
  function visit(n,f,cls=''){
   let l=line(n)
   if(n.type.isError)warnings.push(file+':'+l)
   if(n.name==='ClassDefinition')cls=str(n.getChild('VariableName'))+'.'
   if(n.name==='FunctionDefinition'&&n.getChild('VariableName')){
    let name=cls+str(n.getChild('VariableName'))
    f={file,id:file+':'+name+':'+l,name,line:l,end:line({from:Math.max(n.from,n.to-1)}),body:n.getChild('Body'),type:'Function'}
    functions.push(f)
   }
   if(n.name==='ImportStatement'){
    let s=str(n).replace(/[()\n]/g,' '),from=s.match(/^from\s+([\w.]+)\s+import\s+/)
    for(let part of s.slice(from?from[0].length:6).split(',')){
     let [sym,alias]=part.trim().split(/\s+as\s+/)
     if(!sym)continue
     let path=from?from[1]:sym
     m.bindings.set(alias||sym,{path,sym:from?sym:'',line:l})
    }
   }
   if(n.name==='CallExpression'){
    const target=str(n.firstChild),args=str(n),id=f?.id||file
    let db=/^(sqlite3|psycopg2?|pymysql)\.connect$|^create_engine$/.test(target)
    let host=/^(requests|httpx|aiohttp)\./.test(target)&&args.match(/https?:\/\/([\w.-]+)/)?.[1]
    let sys=db?(args.match(/['"]([\w.-]+\.db)['"]/)?.[1]||target.split('.')[0]):host
    if(sys){
     let sid='@'+sys
     if(!systems.some(x=>x.id===sid)) systems.push({id:sid,name:sys,file,line:l,type:db?'Database':'External API'})
     calls.push({a:id,b:sid,line:l})
    }else calls.push({a:id,target,line:l})
   }
   for(let k of kids(n))visit(k,f,cls)
  }
  visit(language.parser.parse(src).topNode)
 }
 const nodes=[...modules,...functions,...systems],index=new Map(nodes.map(n=>[n.id,n]))
 function resolve(path,file){
  if(path.startsWith('.')){
   let dots=path.match(/^\.+/)[0].length
   path=[...file.split('/').slice(0,-dots),path.slice(dots)].filter(Boolean).join('.')
  }
  let key=path.replaceAll('.','/')+'.py'
  let matches=modules.filter(m=>m.id===key||m.id.endsWith('/'+key))
  return index.get(key)||(matches.length===1&&matches[0])
 }
 for(let m of modules)for(let b of m.bindings.values()){
  b.mod=resolve(b.path+(b.path.endsWith('.')?'':'.')+b.sym,m.file)||resolve(b.path,m.file)
  if(!b.sym)b.mod=resolve(b.path,m.file)
  if(b.mod) imports.push({a:m.id,b:b.mod.id,line:b.line})
 }
 for(let c of calls)if(!c.b){
  let owner=index.get(c.a),m=index.get(owner.file),t=c.target
  let key=[...m.bindings.keys()].find(k=>t===k||t.startsWith(k+'.')),b=m.bindings.get(key)
  if(b&&!b.mod)continue
  let name=b?[b.sym,t.slice(key.length).replace(/^\./,'')].filter(Boolean).join('.'):t.replace(/^self\./,owner.name.split('.').slice(0,-1).join('.')+'.')
  let candidates=functions.filter(f=>f.file===(b?.mod||m).file&&f.name===name)
  if(candidates.length===1)c.b=candidates[0].id
 }
 let edges=calls.filter(c=>c.b)
 function group(id){return id.startsWith('@')?id:index.get(id).file}
 let arch=edges.map(c=>({...c,a:group(c.a),b:group(c.b)})).filter(c=>c.a!==c.b)
 function workflow(f){
  let steps=[],links=[]
  function seq(body,next,loop){
   if(!body)return next
   for(let n of kids(body).reverse()){
    if(!/Statement$/.test(n.name))continue
    let m=index.get(f.file),l=m.lineOf(n)
    let id=f.id+'#'+n.from,branch=n.name==='IfStatement',stop=/Return|Raise/.test(n.name),repeat=/^(While|For)Statement$/.test(n.name)
    let call=edges.find(e=>e.a===f.id&&e.line===l)
    let step={id,file:f.file,line:l,name:m.lines[l-1].trim(),type:branch||repeat?'Branch':stop?'Exit':call?'Call':n.name==='AssignStatement'?'Transform':'Statement'}
    steps.push(step);index.set(id,step)
    if(branch){
     let blocks=n.getChildren('Body')
     let conditions=kids(n).filter(k=>k.name==='if'||k.name==='elif')
     let other=seq(blocks[conditions.length],next,loop)
     for(let i=conditions.length-1;i>=0;i--){
      let line=m.lineOf(conditions[i]),key=i?id+'-'+i:id
      if(i)steps.push({...step,id:key,line,name:m.lines[line-1].trim()})
      let yes=seq(blocks[i],next,loop)
      if(yes)links.push({a:key,b:yes,label:'True'})
      if(other)links.push({a:key,b:other,label:'False'})
      other=key
     }
    }else if(repeat){
     let [body,otherwise]=n.getChildren('Body')
     let enter=seq(body,id,{exit:next,start:id}),leave=seq(otherwise,next,loop)
     if(enter)links.push({a:id,b:enter,label:'Iterate'})
     if(leave)links.push({a:id,b:leave,label:'Done'})
    }else if(loop&&/Break|Continue/.test(n.name)){
     let b=n.name==='BreakStatement'?loop.exit:loop.start
     if(b)links.push({a:id,b})
    }else{
     if(next&&!stop)links.push({a:id,b:next})
     if(n.getChild('Body')){links=links.filter(e=>e.a!==id);let b=seq(n.getChild('Body'),next,loop);if(b)links.push({a:id,b})}
    }
    next=id
   }
   return next
  }
  let start=seq(f.body,null)
  if(start)links.push({a:f.id,b:start})
  return [[f,...steps.reverse()],links]
 }
 return {modules,functions,systems,edges,imports,arch,index,workflow,warnings}
}
export function walk(id,edges,reverse=false){
 let s=new Set([id])
 for(let key of s)for(let e of edges)if(e[reverse?'b':'a']===key)s.add(e[reverse?'a':'b'])
 return [...s]
}
