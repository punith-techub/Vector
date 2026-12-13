import assert from 'node:assert/strict'
import {analyze,walk} from './analysis.mjs'
import {answer} from './assistant.js'
import demo from './demo.js'
const g=analyze(demo)
assert.deepEqual(g.warnings,[])
assert.equal(g.edges.length,8)
assert.equal(g.imports.length,4)
assert.equal(g.arch.length,7)
const f=g.functions[1]
let [steps,edges]=g.workflow(f)
assert.equal(edges.filter(e=>e.label==='True').length,3)
assert.equal(steps.filter(n=>n.type==='Exit').length,4)
assert.ok(steps.filter(n=>n.type==='Exit').every(n=>!edges.some(e=>e.a===n.id)))
assert.deepEqual(answer('What breaks if I change process_transaction?',g).ids,[f.id,g.functions[0].id])
assert.equal(answer('Which modules are affected by changing charge?',g).ids.length,3)
assert.equal(answer('How does data flow from API to database?',g).ids.includes('@api.stripe.com'),false)
assert.ok(answer('How does data flow from API to database?',g).ids.includes('@ledger.db'))
assert.equal(answer('Show the complete customer transaction workflow',g).ids.length,8)
assert.equal(walk('x',[{a:'x',b:'y'},{a:'y',b:'x'}]).length,2)
const other=analyze({'a.py':'from b import calc as c\ndef run():\n    return c()','b.py':'def calc():\n    return 42'})
assert.equal(other.edges[0].b,'b.py:calc:1')
console.log('Graph and assistant tests passed')
import {cobol,cobolDemo} from './cobol.js'
import {evidence} from './evidence.js'
const legacy=cobol(cobolDemo)
assert.equal(legacy.arch.length,5)
assert.equal(legacy.systems.length,2)
assert.equal(legacy.imports[0].b,'CUSTOMER.cpy')
assert.equal(answer('What are the dependencies of CHECKOUT?',legacy).ids.length,6)
const complex=analyze({'test.py':'def run(items):\n    for item in items:\n        if item < 0:\n            continue\n        elif item > 10:\n            break\n        else:\n            print(item)\n    return 0'})
const [nodes,links]=complex.workflow(complex.functions[0])
assert.equal(nodes.filter(n=>n.type==='Branch').length,3)
assert.equal(links.find(l=>l.a===nodes.find(n=>n.line===4).id).b,nodes.find(n=>n.line===2).id)
assert.equal(links.find(l=>l.a===nodes.find(n=>n.line===6).id).b,nodes.find(n=>n.line===9).id)
assert.ok(evidence(g,'Explain charge',[],null).includes('payments.py:3'))
console.log('COBOL, loop, elif and evidence tests passed')
