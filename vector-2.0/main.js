import '@fontsource-variable/inter/index.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import './style.css'
import {createIcons,PanelLeft,Search,FolderOpen,Download,FoldVertical,ListFilter,Maximize,Sparkles,ArrowUp,ChevronDown,ChevronRight,Folder,Box,Network,GitFork,Workflow,Blocks,X,FileCode,ArrowRight,Upload,RotateCcw,GitBranch} from 'lucide'
import {cobol,cobolDemo} from './cobol'
import {evidence} from './evidence'
import demo from './demo'
import {analyze,walk} from './analysis.mjs'
import {draw,colors,esc} from './graph'
import {answer} from './assistant'
const icons=()=>createIcons({icons:{PanelLeft,Search,FolderOpen,Download,FoldVertical,ListFilter,Maximize,Sparkles,ArrowUp,ChevronDown,ChevronRight,Folder,Box,Network,GitFork,Workflow,Blocks,X,FileCode,ArrowRight,Upload,RotateCcw,GitBranch}})
const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],ic=s=>'<i data-lucide="'+s+'"></i>'
const side=$('aside'),panel=$('article'),stage=$('#stage'),graph=$('#graph'),dialog=$('dialog')
const views=['Architecture','Dependencies','Call graph','Workflow']
let legacy,example,page=0,grouped=false,data,project,view,selected,focus,fn,hidden,layout,nodes,edges,x,y,z,timer
function tell(msg){clearTimeout(timer);$('#notice').textContent=msg;$('#notice').hidden=false;timer=setTimeout(()=>$('#notice').hidden=true,3800)}
const python='<svg viewBox="0 0 24 24" aria-label="Python"><path fill="#3776ab" d="M6 10V4Q6 1 12 1T18 4V10Q18 12 16 12H9Q5 12 5 17H3Q0 17 0 12T3 7H13V6H6Z"/><path fill="#ffbf26" transform="rotate(180 12 12)" d="M6 10V4Q6 1 12 1T18 4V10Q18 12 16 12H9Q5 12 5 17H3Q0 17 0 12T3 7H13V6H6Z"/><circle fill="white" cx="9" cy="4" r="1"/><circle fill="white" cx="15" cy="20" r="1"/></svg>'
function load(files,name){
 legacy=Object.keys(files).some(f=>/\.(cbl|cob|cpy)$/i.test(f))
 example=files===demo||files===cobolDemo
 data=legacy?cobol(files):analyze(files);project=name
 all('nav button')[3].hidden=legacy
 grouped=data.modules.length>18
 fn=data.functions.find(f=>f.name==='process_transaction')||data.functions[0]
 $('#project').innerHTML=ic('box')+esc(name)+ic('chevron-down')
 $('footer').innerHTML='<i></i> '+data.modules.length+' files analyzed <div class="grow"></div>'+(legacy?'COBOL':python+' Python')
 let dirs=new Map()
 data.modules.forEach((m,i)=>{
  let d=m.file.split('/').slice(0,-1).join('/')
  dirs.set(d,(dirs.get(d)||'')+'<button data-file="'+i+'">'+(legacy?ic('file-code'):python)+esc(m.file.split('/').pop())+'</button>')
 })
 $('#tree').innerHTML=[...dirs].map(([d,s])=>d?'<details open><summary>'+ic('chevron-right')+ic('folder')+esc(d)+'</summary><div>'+s+'</div></details>':s).join('')
 all('[data-file]').forEach(b=>b.onclick=()=>{let m=data.modules[b.dataset.file];switchView(0);inspect(m)})
 switchView(0)
 if(data.warnings.length)tell('Partial parse · Check '+data.warnings.slice(0,3).join(', '))
}
$('nav').innerHTML=views.map((s,i)=>'<button>'+ic(['blocks','network','git-fork','workflow'][i])+s+'</button>').join('')
all('nav button').forEach((b,i)=>b.onclick=()=>switchView(i))
$('#menu').onclick=()=>side.classList.toggle('open')
$('#collapse').onclick=()=>{let state=!$('details[open]');all('details').forEach(d=>d.open=state)}
function switchView(i,ids){
 page=0;view=i;focus=ids;selected=null;panel.hidden=true;side.classList.remove('open');hidden=new Set()
 all('nav button').forEach((b,j)=>b.classList.toggle('active',i===j))
 $('h1').textContent=views[i]
 render()
}
function render(fit=true){
 let {modules,systems,functions,arch,imports,index}=data
 let flow=view===3
 if(legacy)imports=arch
 ;[nodes,edges]=view===0?[[...modules,...systems],arch]:view===1?[legacy?[...modules,...systems]:modules,imports]:view===2?[[...functions,...systems,...modules.filter(m=>data.edges.some(e=>e.a===m.id))],data.edges]:fn?data.workflow(fn):[[],[]]
 if(legacy&&view===2)nodes=[...modules,...systems.filter(n=>data.edges.some(e=>e.b===n.id))]
 let packages=view===0&&grouped&&!focus&&!selected
 if(packages){let groups=new Map(),map=new Map();for(let m of modules){let key=m.file.split('/').slice(0,-1).join('/')||'Root';if(!groups.has(key))groups.set(key,{id:'group:'+key,type:'Package',label:key,members:[]});let item=groups.get(key);item.members.push(m);item.subtitle=item.members.length+' files';map.set(m.id,item.id)}nodes=[...groups.values(),...systems];edges=edges.map(e=>({a:map.get(e.a)||e.a,b:map.get(e.b)||e.b})).filter(e=>e.a!==e.b)}
 let types=[...new Set(nodes.map(n=>n.type))]
 nodes=nodes.filter(n=>!hidden.has(n.type))
 let total=nodes.length,limit=40
 if(total>limit){
  let important=new Set([selected,...(focus||[]),...edges.filter(e=>e.a===selected||e.b===selected).flatMap(e=>[e.a,e.b])])
  nodes.sort((a,b)=>Number(important.has(b.id))-Number(important.has(a.id)))
  page=Math.min(page,Math.ceil(total/limit)-1);nodes=nodes.slice(page*limit,(page+1)*limit)
 }
 let keys=new Set(nodes.map(n=>n.id))
 edges=edges.filter(e=>keys.has(e.a)&&keys.has(e.b))
 $('#info').textContent=nodes.length+' '+['components','modules','nodes','steps'][view]+'  ·  '+edges.length+' '+['connections',legacy?'dependencies':'imports','calls','paths'][view]+(total>limit?' on page':'')
 $('#filters').hidden=flow
 $('#legend').innerHTML=flow||focus?'':types.filter(t=>!hidden.has(t)).map(t=>'<span><i style="background:'+colors[t]+'"></i>'+t+'</span>').join('')
 $('#context').innerHTML=flow&&fn?'<select aria-label="Workflow function">'+functions.map((f,i)=>'<option value="'+i+'" '+(f===fn?'selected':'')+'>'+esc(f.name+' · '+f.file)+'</option>').join('')+'</select><button class="outline" id="step">Step →</button>':focus?'<button class="outline" id="clear">Clear highlights ×</button>':''
 let toolbar=$('#tools')
 toolbar.innerHTML=(!view&&!focus&&modules.length>1?'<button id="group">'+(packages?'Show files':'Group folders')+'</button>':'')+(total>limit?'<button id="prev">←</button>'+ (page+1)+' / '+Math.ceil(total/limit)+' · '+total+' nodes<button id="next">→</button>':'')
 if($('#group'))$('#group').onclick=()=>{grouped=!packages;switchView(0)}
 if($('#prev')){
  $('#prev').onclick=()=>{page=Math.max(0,page-1);render()}
  $('#next').onclick=()=>{page++;render()}
 }
 if($('#clear'))$('#clear').onclick=()=>switchView(view)
 if($('#step')){
  $('select').onchange=e=>{fn=functions[e.target.value];switchView(3)}
  $('#step').onclick=()=>{
   let opts=edges.filter(e=>e.a===selected)
  if(opts.length>1){modal('Choose a branch',opts.map(e=>'<button>'+e.label+' → '+esc(index.get(e.b).name)+'</button>').join(''),i=>inspect(index.get(opts[i].b)));return}
   inspect(index.get(opts[0]?.b||fn.id))
  }
 }
 $('#filters').onclick=()=>modal('Show components',types.map(t=>'<button>'+(hidden.has(t)?'○ ':'✓ ')+t+'</button>').join('')+'<button>Reset filters</button>',i=>{
  let t=types[i];if(!t)hidden.clear();else if(hidden.has(t))hidden.delete(t);else if(types.length>hidden.size+1)hidden.add(t)
  render()
 })
 all('[data-file]').forEach(b=>b.classList.toggle('active',modules[b.dataset.file].id===index.get(selected)?.file))
 if(!nodes.length){layout=null;graph.innerHTML='<text x="20%" y="50%">No functions found in these files</text>';$('#mini').innerHTML='';return}
 layout=draw(nodes,edges,selected,focus,flow)
 graph.innerHTML='<g id="world" font-family="Inter Variable,Arial,sans-serif" fill="#19253b">'+layout.svg+'</g>'
 all('.node').forEach(b=>{b.onclick=()=>{if(!moved)inspect(nodes[b.dataset.i])};b.onkeydown=e=>{if(e.key==='Enter')inspect(nodes[b.dataset.i])}})
 if(fit)reset();else transform()
}
function transform(){
 if(!layout)return
 $('#world').setAttribute('transform','translate('+x+' '+y+') scale('+z+')')
 $('#percent').textContent=Math.round(z*100)+'%'
 $('#mini').innerHTML='<svg viewBox="0 0 '+layout.width+' '+layout.height+'">'+layout.mini+'<rect x="'+Math.max(0,-x/z)+'" y="'+Math.max(0,-y/z)+'" width="'+Math.max(0,Math.min(layout.width,(stage.clientWidth-x)/z)-Math.max(0,-x/z))+'" height="'+Math.max(0,Math.min(layout.height,(stage.clientHeight-y)/z)-Math.max(0,-y/z))+'" fill="#4375ff0a" stroke="#7296fb" stroke-width="9"/></svg>'
}
function reset(){
 if(!layout)return
 let w=stage.clientWidth,h=stage.clientHeight
 z=Math.max(.35,Math.min(1.15,(w-50)/layout.width,(h-220)/layout.height))
 x=(w-layout.width*z)/2;y=Math.max(121,(h-layout.height*z)/2+10);transform()
}
function zoom(f,a=stage.clientWidth/2,b=stage.clientHeight/2){
 let next=Math.min(3,Math.max(.09,z*f));x=a+(x-a)*next/z;y=b+(y-b)*next/z;z=next;transform()
}
$('#fit').onclick=$('#percent').onclick=reset
$('#plus').onclick=()=>zoom(1.2);$('#minus').onclick=()=>zoom(1/1.2)
stage.onwheel=e=>{e.preventDefault();let r=stage.getBoundingClientRect();zoom(Math.exp(-e.deltaY*.0015),e.clientX-r.left,e.clientY-r.top)}
let drag,moved=false
stage.onpointerdown=e=>{moved=false;drag=[e.clientX,e.clientY,x,y]}
window.onpointermove=e=>{if(!drag)return;let dx=e.clientX-drag[0],dy=e.clientY-drag[1];if(Math.abs(dx)+Math.abs(dy)>4)moved=true;if(moved){x=drag[2]+dx;y=drag[3]+dy;transform()}}
window.onpointerup=window.onpointercancel=()=>drag=null
$('#mini').onclick=e=>{if(!layout)return;let p=new DOMPoint(e.clientX,e.clientY).matrixTransform($('#mini svg').getScreenCTM().inverse());x=stage.clientWidth/2-p.x*z;y=stage.clientHeight/2-p.y*z;transform()}
window.onresize=reset
function modal(title,html,cb){
 dialog.innerHTML='<button class="close" aria-label="Close">'+ic('x')+'</button><h2>'+esc(title)+'</h2>'+html
 dialog.querySelector('.close').onclick=()=>dialog.close()
 if(cb)all('dialog button:not(.close)').forEach((b,i)=>b.onclick=()=>{dialog.close();cb(i)})
 icons();dialog.showModal()
}
const close=()=>{panel.hidden=true;selected=null;render()}
function viewLinks(){return [...data.arch,...data.imports]}
function inspect(n,line=n.line){
 if(n.members){modal(n.label,n.members.map(m=>'<button>'+esc(m.file)+'</button>').join(''),i=>{grouped=false;inspect(n.members[i])});return}
 page=0
 side.classList.remove('open')
 let m=data.index.get(n.file)
 selected=n.id
 let choices=data.functions.filter(f=>f.file===n.file)
 let f=choices.find(f=>line>=f.line&&line<=f.end)||choices[0]
 let outgoing=data.edges.filter(e=>e.a===(view===3?fn.id:n.id)&&e.line===line)
 panel.hidden=false
 panel.innerHTML='<div><button class="close">'+ic('x')+'</button><h2>'+esc(n.name)+'</h2><small>'+esc(n.file)+' · L'+line+'</small></div><pre>'+m.lines.map((s,i)=>'<div class="'+(i+1===line?'on':'')+'"><span>'+(i+1)+'</span>'+esc(s).replace(/(&quot;.*?&quot;|\b(?:from|import|def|return|with|if|else|as|not|or|and|class)\b)/g,t=>t.startsWith('&')?'<i>'+t+'</i>':'<b>'+t+'</b>')+'</div>').join('')+'</pre><div id="links"></div>'
 $('article .close').onclick=close
 function action(label,cb){let b=document.createElement('button');b.textContent=label; b.onclick=cb;$('#links').append(b)}
 for(let e of outgoing)action('Follow → '+data.index.get(e.b).name,()=>{switchView(2);inspect(data.index.get(e.b))})
 if(f)action('Explore workflow → '+f.name,()=>{fn=f;switchView(3);inspect(f)})
 if(view!==3){
  let links=view===0?viewLinks():view===1?(legacy?data.arch:data.imports):data.edges
  for(let rev of [true,false]){
   let ids=walk(n.id,links,rev)
   action((rev?'Upstream impact':'Downstream dependencies')+' · '+(ids.length-1),()=>{focus=ids;render()})
  }
 }else for(let e of edges.filter(e=>e.a===n.id))action((e.label||'Next')+' → '+data.index.get(e.b).name,()=>inspect(data.index.get(e.b)))
 if(choices.length){
  $('#links').insertAdjacentHTML('beforeend','<h3>Functions in this file</h3>')
  choices.forEach(f=>action('ƒ  '+f.name+'  ·  L'+f.line,()=>{switchView(2);inspect(f)}))
 }
 all('pre div').forEach((b,i)=>b.onclick=()=>{
  let target=choices.findLast(f=>i+1>=f.line&&i+1<=f.end)
  if(target){fn=target;switchView(3);inspect(nodes.find(n=>n.line===i+1)||target,i+1)}
  else{switchView(0);inspect(m,i+1)}
 })
 let keepViewport=view===3&&z>=.65
 icons();render(!keepViewport)
 $('pre').scrollTop=Math.max(0,(line-4)*22)
 let loc=layout?.g.node(n.id)
 if(loc&&(z<.65||x+loc.x*z<70||y+loc.y*z<125||y+loc.y*z>stage.clientHeight-80||x+loc.x*z>stage.clientWidth-70)){
  z=Math.max(.85,z);x=stage.clientWidth/2-loc.x*z;y=stage.clientHeight*(view===3?.38:.5)-loc.y*z;transform()
 }
}
$('#search').onclick=()=>{
 modal('Search code','<input placeholder="File, function or source text"><div id="results"></div>')
 let input=$('dialog input')
 input.oninput=()=>{
  let q=input.value.toLowerCase()
  let hits=[...data.modules,...data.functions,...data.systems].filter(n=>(n.name+' '+n.file).toLowerCase().includes(q)).map(n=>[n,n.line,n.name])
  if(q)for(let m of data.modules)m.lines.forEach((s,i)=>{if(hits.length<45&&s.toLowerCase().includes(q))hits.push([m,i+1,s.trim()])})
  $('#results').innerHTML=hits.length?hits.slice(0,45).map(([n,l,s])=>'<button>'+esc(s)+' <small>'+esc(n.file)+':'+l+'</small></button>').join(''):'<p>No matches</p>'
  all('#results button').forEach((b,i)=>b.onclick=()=>{let [n,l]=hits[i];dialog.close();switchView(n.type==='Function'?2:0);inspect(n,l)})
 };input.oninput();input.focus()
}
window.onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='k'){e.preventDefault();$('#search').click()}else if(e.key==='Escape'&&!dialog.open)close()}
$('#ask').onclick=()=>{
 let f=data.functions.find(f=>f.id===selected)||data.functions.find(f=>data.edges.some(e=>e.b===f.id))||fn
 modal('Ask Vector','<form><input required maxlength="600" placeholder="Ask about this codebase"><button class="blue">Ask</button></form><p class="consent"><input id="cloud" type="checkbox" '+(example?'checked':'')+'> Ask self-hosted Qwen · Sends your question, graph and source excerpts to the app server. Only enable for shareable code.</p><div id="results"></div>')
 let input=$('dialog input')
 let examples=['Show the complete customer transaction workflow','What breaks if I change '+(f?.name||data.modules[0].name)+'?','How does data flow from API to database?']
 if(legacy)examples=['What are the dependencies of '+data.modules[0].name+'?','Which calls are unresolved?']
 $('#results').innerHTML=examples.map(s=>'<button>'+ic('arrow-right')+esc(s)+'</button>').join('')
 icons()
 all('#results button').forEach((b,i)=>b.onclick=()=>{input.value=examples[i];$('form').requestSubmit()})
 $('form').onsubmit=e=>{
  e.preventDefault()
  let a=answer(input.value,data,data.index.get(selected))
  if(legacy&&a.view===2)a.view=0
  $('#results').innerHTML='<p>'+esc(a.description)+'</p>'+(a.ids.length?'<button class="blue" id="show">Highlight on map</button>':'')+a.ids.map(id=>{let n=data.index.get(id);return '<button data-ref>'+esc(n.name)+' <small>'+esc(n.file)+' · L'+n.line+'</small></button>'}).join('')
  if($('#cloud').checked){
   let box=document.createElement('div')
   box.className='model'
   box.textContent='Qwen is reading the code… The first answer can take a minute. You can explore the graph below now.'
   $('#results').prepend(box)
   let body=JSON.stringify({question:input.value,evidence:[a.description, a.ids.map(id=>data.index.get(id).name).join(' → '),evidence(data,input.value,a.ids,data.index.get(selected))].join('\n').slice(0,2400)})
   fetch('/api/ask',{method:'POST',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(120000)})
    .then(async r=>{let result=await r.json();if(!r.ok||!result.text)throw Error()
     box.innerHTML='<small>Generated by '+esc(result.model.split('/').pop())+' · Verify against source</small><p></p>'
     let target=box.querySelector('p')
     for(let part of result.text.replaceAll('**','').replaceAll(String.fromCharCode(96),'').split(/([\w./-]+(?:\.py|\.cbl|\.cpy|\.cob):\d+)/ig)){
      let [file,l]=part.split(':')
      let m=data.modules.find(n=>n.file===file)||data.modules.find(n=>n.file.endsWith('/'+file))
      if(m&&m.lines[Number(l)-1]!=null){let b=document.createElement('button');b.textContent=part;b.onclick=()=>{dialog.close();switchView(0);inspect(m,Number(l))};target.append(b)}
      else target.append(document.createTextNode(part))
     }
    }).catch(()=>box.textContent='Self-hosted model unavailable · Local analysis below')
  }
  if($('#show'))$('#show').onclick=()=>{dialog.close();switchView(a.view,a.ids)}
  all('[data-ref]').forEach((b,i)=>b.onclick=()=>{dialog.close();switchView(a.view,a.ids);inspect(data.index.get(a.ids[i]))})
 };input.focus()
}
$('#project').onclick=$('#upload').onclick=()=>modal('Open a project','<p>Choose Python (.py) or COBOL (.cbl, .cob, .cpy). Local by default. Up to 250 files and 2 MB per language.</p><button>'+ic('folder-open')+'Open folder</button><button>'+ic('upload')+'Select files</button><hr><button>'+ic('rotate-ccw')+'Load ledger-core demo</button><button>Load COBOL checkout demo</button>',i=>i===3?load(cobolDemo,'checkout-mainframe'):i===2?load(demo,'ledger-core'):$(i?'#files':'#folder').click())
for(let input of all('input[type=file]'))input.onchange=async()=>{
 let files=[...input.files].filter(f=>/\.(py|cbl|cob|cpy)$/i.test(f.name)&&!/(^|\/)(\.?venv|node_modules|\.git)\//.test(f.webkitRelativePath))
 input.value=''
 if(files.some(f=>/\.py$/i.test(f.name))&&files.some(f=>!/\.py$/i.test(f.name)))return tell('Choose a single language per import')
 if(!files.length||files.length>250||files.reduce((s,f)=>s+f.size,0)>2000000)return tell('Choose 1–250 supported files under 2 MB')
 try{
 let items=await Promise.all(files.map(async f=>[f.webkitRelativePath.split('/').slice(1).join('/')||f.name,(await f.text()).replaceAll('\r','')]))
 if(new Set(items.map(x=>x[0])).size!==items.length)return tell('Duplicate filenames · Import their parent folder')
 load(Object.fromEntries(items),files[0].webkitRelativePath.split('/')[0]||files[0].name)
 }catch{tell('Could not analyze this selection. Try a smaller folder.')}
}
$('#export').onclick=()=>{
 if(!layout)return tell('No graph to export')
 let a=document.createElement('a')
 a.download=project+'-'+views[view]+'.svg'
 a.href=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="'+layout.width+'" height="'+layout.height+'" font-family="Arial,sans-serif" fill="#19253b"><rect width="100%" height="100%" fill="#f8fafd"/>'+layout.svg+'</svg>'],{type:'image/svg+xml'}))
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
load(demo,'ledger-core')
icons()



