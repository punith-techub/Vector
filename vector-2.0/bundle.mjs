import {mkdirSync,copyFileSync} from 'node:fs'
mkdirSync('dist/api',{recursive:true})
for(const file of ['package.json','vercel.json'])copyFileSync('server/'+file,'dist/'+file)
copyFileSync('api/ask.js','dist/api/ask.js')
