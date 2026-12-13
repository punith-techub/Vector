import * as dagre from '@dagrejs/dagre'
export const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export const colors={API:'#2872fa',Service:'#8253ed',Storage:'#0ca38e',Database:'#08a378','External API':'#ec8b24',Function:'#3567ed',Branch:'#d8870b',Statement:'#8456ed',Exit:'#009d83'}
Object.assign(colors,{Program:'#2b66e4',Copybook:'#028b86',Unresolved:'#c16c13',Call:'#196ac7',Transform:'#008c7a',Package:'#7762d9'})
function icon(t,c){
 let cube='<path d="M2 11L20 2 38 11 20 21Z" fill="url(#'+c.slice(1)+')"/><path d="M2 11L20 21V40L2 30Z" fill="'+c+'"/><path d="M38 11L20 21V40L38 30Z" fill="'+c+'"/><path d="M38 11L20 21V40L38 30Z" fill="#14207b" opacity=".24"/>'
 if(t==='Database'||t==='Storage')return [22,12,2].map(y=>'<g transform="translate(0 '+y+')"><path fill="'+c+'" stroke="white" d="M2 6v9a18 6 0 0 0 36 0V6Z"/><ellipse cx="20" cy="6" rx="18" ry="6" fill="url(#'+c.slice(1)+')"/></g>').join('')
 if(t==='Service'||t==='Function')return [19,10,1].map(y=>'<g transform="translate(0 '+y+')"><path d="M0 10L20 0 40 10 20 21Z" fill="url(#'+c.slice(1)+')"/><path d="M0 10L20 21 40 10V14L20 25 0 14Z" fill="'+c+'"/><path d="M20 21L40 10V14L20 25Z" fill="#241185" opacity=".35"/></g>').join('')
 if(t==='External API')return '<circle cx="20" cy="21" r="19" fill="url(#'+c.slice(1)+')"/><g fill="none" stroke="white" stroke-width="1.4"><ellipse cx="20" cy="21" rx="9" ry="18"/><path d="M2 21H38M5 11Q20 15 35 11M5 31Q20 27 35 31"/></g>'
 return cube+'<path d="M7 19l8 5m-8 1 8 5" stroke="white" stroke-width="2"/>'
}
const title=n=>n.id.startsWith('@')?(n.name==='api.stripe.com'?'Stripe API':n.name):n.file===n.id?(n.type==='API'?'API ':'')+n.name.replaceAll('_',' ').replace(/\b\w/g,x=>x.toUpperCase()):n.name
export function draw(nodes,edges,selected,focus,flow){
 let g=new dagre.graphlib.Graph().setGraph({rankdir:flow?'TB':'LR',ranksep:flow?41:72,nodesep:flow?36:62,marginx:12,marginy:12}).setDefaultEdgeLabel(()=>({}))
 let w=flow?322:206,h=flow?56:104
 nodes.forEach(n=>g.setNode(n.id,{width:w,height:h}))
 for(let e of edges)if(g.hasNode(e.a)&&g.hasNode(e.b))g.setEdge(e.a,e.b,e)
 dagre.layout(g)
 let {width,height}=g.graph()
 let svg='<defs><filter id="shadow" x="-20%" y="-30%" width="140%" height="170%"><feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#34476c" flood-opacity=".09"/></filter>'+Object.values(colors).map(c=>'<linearGradient id="'+c.slice(1)+'" x2=".9" y2="1"><stop stop-color="'+c+'" stop-opacity=".38"/><stop offset="1" stop-color="'+c+'"/></linearGradient>').join('')+'<marker id="arrow" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0 1L8 5 0 9Z" fill="#698bef"/></marker></defs>'
 let mini=''
 for(let e of g.edges()){
  let a=g.node(e.v),b=g.node(e.w),link=g.edge(e),hot=focus?.includes(e.v)&&focus.includes(e.w)
  let x=a.x+(flow?0:w/2),y=a.y+(flow?h/2:0),u=b.x-(flow?0:w/2)-1,v=b.y-(flow?h/2:0)
  let d=flow?'M'+a.x+' '+y+'C'+a.x+' '+(y+28)+' '+b.x+' '+(v-28)+' '+b.x+' '+v:'M'+x+' '+y+'C'+(x+42)+' '+y+' '+(u-42)+' '+v+' '+u+' '+v
  if(flow&&v<=y){
   d='M'+(a.x+w/2)+' '+a.y+' Q'+(a.x+w/2+60)+' '+((a.y+b.y)/2)+' '+(b.x+w/2)+' '+b.y
  }else if(!flow&&(u<=x||u-x>100)) {
   let pts=link.points
   d='M'+pts.map(p=>p.x+','+p.y).join(' L')
  }
  svg+='<g opacity="'+(focus&&!hot?.23:1)+'"><path d="'+d+'" stroke="'+(hot?'#225aff':'#87a5f6')+'" stroke-width="'+(hot?3:1.8)+'" fill="none" marker-end="url(#arrow)"/>'+(link.label?'<text x="'+((a.x+b.x)/2+6)+'" y="'+((y+v)/2+3)+'" font-size="12" stroke="#f8fafd" stroke-width="5" paint-order="stroke">'+link.label+'</text>':'')+'</g>'
  mini+='<path d="'+d+'" stroke="#adc0ea" fill="none" stroke-width="7"/>'
 }
 for(let [i,n] of nodes.entries()){
  let {x,y}=g.node(n.id),c=colors[n.type],on=n.id===selected||focus?.includes(n.id)
  let name=n.label||title(n),sub=n.subtitle||(n.file===n.id?n.file.split('/').pop():n.id.startsWith('@')?(n.type==='Database'&&n.name.endsWith('.db')?'SQLite':n.name):n.file.split('/').pop()+' : '+n.line)
  let clip=(s,k)=>esc(s.length>k?s.slice(0,k-1)+'…':s)
  let transform='translate('+(x-w/2)+' '+(y-h/2)+')'
  mini+='<rect transform="'+transform+'" width="'+w+'" height="'+h+'" rx="18" fill="'+c+'" opacity=".62"/>'
  svg+='<g class="node" tabindex="0" role="button" data-i="'+i+'" transform="'+transform+'" opacity="'+(focus&&!on?.38:1)+'"><title>'+esc(name+' · '+n.file)+'</title><rect class="card" rx="14" width="'+w+'" height="'+h+'" fill="white" stroke="'+(on?'#336bff':'#d5ddec')+'" stroke-width="'+(on?2:1.2)+'" filter="url(#shadow)"/>'
  if(flow)svg+='<rect x="10" y="12" width="4" height="32" rx="2" fill="'+c+'"/><text x="23" y="22" fill="'+c+'" font-size="11" font-weight="600">'+n.type+' · L'+n.line+'</text><text x="23" y="41" font-size="13" font-family="monospace">'+clip(name,36)+'</text>'
  else svg+='<g transform="translate(15 12) scale(.92)">'+icon(n.type,c)+'</g><text x="63" y="28" font-size="11" font-weight="600" fill="'+c+'">'+n.type+'</text><text x="63" y="48" font-weight="650" font-size="15">'+clip(name,16)+'</text><path d="M0 65H206" stroke="#e7ebf3"/><text x="15" y="89" font-size="12" font-family="JetBrains Mono,monospace" fill="#64748c">'+clip(sub,21)+'</text><path d="M184 80l5 5-5 5" stroke="#8393ae" stroke-width="1.6" fill="none"/>'
  if(!flow)for(let side of [0,w])if(side?g.outEdges(n.id).length:g.inEdges(n.id).length)svg+='<circle cx="'+side+'" cy="52" r="4" fill="#fff" stroke="#6f95f7" stroke-width="2"/>'
  svg+='</g>'
 }
 return {width,height,mini,svg,g}
}
