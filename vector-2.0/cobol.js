export const cobolDemo={
 'CHECKOUT.cbl':"       IDENTIFICATION DIVISION.\n       PROGRAM-ID. CHECKOUT.\n       DATA DIVISION.\n       WORKING-STORAGE SECTION.\n       COPY CUSTOMER.\n       PROCEDURE DIVISION.\n           CALL 'VALIDATE' USING CUSTOMER-ID.\n           CALL 'POSTPAY' USING CUSTOMER-ID.\n           STOP RUN.",
 'CUSTOMER.cpy':"       01 CUSTOMER-ID PIC X(10).",
 'VALIDATE.cbl':"       IDENTIFICATION DIVISION.\n       PROGRAM-ID. VALIDATE.\n       PROCEDURE DIVISION.\n           CALL 'LOOKUP'.\n           GOBACK.",
 'POSTPAY.cbl':"       IDENTIFICATION DIVISION.\n       PROGRAM-ID. POSTPAY.\n       PROCEDURE DIVISION.\n           CALL 'LEDGER'.\n           GOBACK."
}
export function cobol(files){
 const modules=Object.entries(files).map(([file,s])=>{
  let lines=s.split('\n'),i=lines.findIndex(l=>/PROGRAM-ID\./i.test(l))
  let name=lines[i]?.match(/PROGRAM-ID\.\s*([\w-]+)/i)?.[1]||file.split('/').pop().split('.')[0]
  return {id:file,file,name:name.toUpperCase(),line:i+1||1,lines,type:/\.cpy$/i.test(file)?'Copybook':'Program'}
 })
 let systems=[],edges=[],imports=[],warnings=[]
 for(let m of modules)m.lines.forEach((raw,i)=>{
  if(/^(?:.{6}[*\/]|\s*\*)/.test(raw))return
  const line=raw.split('*>')[0]
  for(let [,op,,name] of line.matchAll(/\b(CALL|COPY)\s+(['"]?)([\w-]+)\2/gi)){
   const copy=op.toUpperCase()==='COPY'
   if(!copy&&!/CALL\s+['"]/i.test(line)){warnings.push(m.file+':'+(i+1));continue}
   name=name.toUpperCase()
   let matches=modules.filter(n=>n.name===name&&(n.type==='Copybook')===copy)
   let id=matches.length===1?matches[0].id:'@'+(copy?'copy:':'call:')+name
   if(id.startsWith('@')&&!systems.some(n=>n.id===id))systems.push({name,id,file:m.file,line:i+1,type:'Unresolved'})
   ;(copy?imports:edges).push({a:m.id,b:id,line:i+1,target:op.toUpperCase()})
  }
 })
 return {modules,systems,functions:[],edges,imports,arch:[...edges,...imports],warnings,index:new Map([...modules,...systems].map(n=>[n.id,n])),workflow:()=>[[],[]]}
}
