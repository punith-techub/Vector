import {walk} from './analysis.mjs'
const samples={
 impact:['what breaks if I change remove edit rename modify update this function','impact affected modules upstream callers who calls uses depends on this blast radius'],
 data:['how does data flow from api to database storage sqlite','where are records stored saved persisted written database reads writes db'],
 workflow:['show complete customer transaction workflow path process steps','trace execution flow end to end what happens when customer pays how does work'],
 branches:['what conditions reject a payment branches failures errors exits returns','when declined review invalid high risk branch decision'],
 dependencies:['list dependencies downstream imports external systems calls what does depend on','which functions are called by this module'],
 explain:['what is explain describe summarize purpose overview architecture codebase','how many files modules functions']
}
const tokens=s=>s.toLowerCase().match(/[a-z]+/g)?.filter(t=>!['a','the','of','i','is','it','this','are','in','to','what','how','does','which','show','me','on','by','when','if'].includes(t))||[]
const corpus=Object.entries(samples).flatMap(([intent,rows])=>rows.map(s=>({intent,words:new Set(tokens(s))})))
// TF-IDF nearest-neighbor intent model. Only graph evidence supplies the answer.
function predict(q){
 let words=new Set(tokens(q))
 const weight=w=>1+Math.log((1+corpus.length)/(1+corpus.filter(r=>r.words.has(w)).length))
 const sum=a=>[...a].reduce((v,w)=>v+weight(w)**2,0)
 let best=0,intent
 for(let r of corpus){
  let score=sum([...words].filter(w=>r.words.has(w)))/Math.sqrt(sum(words)*sum(r.words))
  if(score>best){intent=r.intent;best=score}
 }
 return intent
}
export function answer(q,g,current){
 let {functions,modules,systems,edges,arch,index,imports}=g
 let named=[...functions,...modules,...systems].sort((a,b)=>b.name.length-a.name.length).find(n=>q.toLowerCase().includes(n.name.toLowerCase()))
 let normalized=named?q.toLowerCase().replace(named.name.toLowerCase(),''):q
 let intent=predict(normalized),n=named||current||functions[0]||modules[0]
 if(/\b(change|changes|changed|modify|impact|affected|breaks?|upstream|callers?)\b/i.test(normalized))intent='impact'
 if(/\b(database|db|sqlite)\b/i.test(normalized)&&intent!=='impact')intent='data'
 if(!functions.includes(n)&&!systems.includes(n))n=index.get(n.file)
 let links=modules.includes(n)?[...arch,...imports]:edges
 let ids=walk(n.id,links),view=modules.includes(n)?0:2
 let description=''
 if(/unresolved|missing/i.test(q)&&systems.some(s=>s.type==='Unresolved')){
  ids=systems.filter(n=>n.type==='Unresolved').map(n=>n.id)
  view=0
  description='No matching program or copybook was found for '+ids.map(id=>index.get(id).name).join(', ')+'.'
 }else if(intent==='impact'){
  ids=walk(n.id,links,true)
  let direct=new Set(links.filter(x=>x.b===n.id).map(x=>x.a))
  const sites=links.filter(e=>e.b===n.id).map(e=>index.get(e.a).name+' in '+index.get(e.a).file+':'+e.line)
  description='Changing '+n.name+' may affect '+direct.size+' direct and '+(ids.length-direct.size-1)+' indirect callers or importers.'+(sites.length?' Direct references include '+[...new Set(sites)].slice(0,4).join(', ')+'.':'')
 }else if(intent==='data'){
  let start=named||functions.find(f=>index.get(f.file).type==='API')||functions[0]||n
  view=modules.includes(start)?0:2
  links=view===0?arch:edges
  let db=systems.filter(s=>s.type==='Database').flatMap(s=>walk(s.id,links,true))
  ids=walk(start.id,links).filter(id=>db.includes(id))
  const sql=ids.flatMap(id=>{let x=index.get(id);return !x.body?[]:index.get(x.file).lines.slice(x.line-1,x.end).flatMap((s,i)=>{let op=s.match(/\b(SELECT|INSERT|UPDATE|DELETE)\b/i);return op?[x.name+' uses '+op[1].toUpperCase()+' at '+x.file+':'+(x.line+i)]:[]})})
  description=ids.length?'Possible database paths from '+start.name+'. '+(sql.length?sql.join('. ')+'. ':'')+'Inspect the source to verify which values pass through.':'No resolved database path from '+start.name+'.'
 }else if(intent==='workflow'||intent==='branches'){
  let f=functions.find(x=>x===named)||functions.find(x=>x.file===named?.file)||functions[0]
  if(!f)return {description:'No function found for a workflow.',ids:[],view:0}
  ids=[];view=2
  function trace(id){if(ids.includes(id))return;ids.push(id);for(let e of edges)if(e.a===id)trace(e.b)}
  trace(f.id)
  let decisions=ids.map(id=>index.get(id)).filter(x=>x.body).flatMap(x=>index.get(x.file).lines.slice(x.line,x.end).filter(l=>/^\s*if /.test(l)).map(l=>l.trim().slice(3,-1)))
  description='Starting at '+f.name+', these are reachable calls in source order. Branches can skip later steps.'+(decisions.length?' Check '+decisions.join(' • ')+'.':'')
 }else if(intent==='dependencies'){
  description=n.name+' reaches '+(ids.length-1)+' other components through resolved '+(view?'calls.':'imports and calls.')
 }else if(intent==='explain'||named){
  description=named?n.name+' is a '+n.type.toLowerCase()+' in '+n.file+'. Its reachable dependencies are shown below.':modules.length+' Python files define '+functions.length+' functions and reference '+systems.length+' detected integrations.'
  if(!named){view=0;ids=[...modules,...systems].map(n=>n.id)}
 }else return {description:'Try a function name, an impact question, a workflow or a database path.',ids:[],view:0}
 return {description,ids,view}
}
