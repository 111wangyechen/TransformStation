import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
const url='http://127.0.0.1:'+ (process.env.STATION_PORT||4173)
const html=await (await fetch(url)).text()
const token=html.match(/name="station" content="([^"]+)"/)?.[1]
assert.ok(token)
assert.equal((await fetch(url+'/api',{method:'POST'})).status,404)
assert.equal((await fetch(url+'/api',{method:'POST',headers:{origin:'https://external.invalid','x-station':token}})).status,403)
for(const file of ['style.css','app.js'])assert.equal((await fetch(url+'/'+file)).status,200)
let project=''
async function call(op:string,d={}){
  const r=await fetch(url+'/api',{method:'POST',headers:{'x-station':token!},body:JSON.stringify({project,op,...d})})
  const {data,error}=await r.json() as any
  assert.equal(error,undefined)
  return data
}
project=await call('create',{name:'HTTP · 本地演示'})
const {p}=await call('state')
const connection='demo'
await call('start',{agent:p.agents[0].id,text:'测试',auto:true,connection})
async function run(){
  const job=(await call('state')).p.job.id
  const {prompt}=await call('preview',{connection})
  await call('run',{prompt,job,connection})
}
async function until(status:string){
  for(let i=0;i<80;i++){
    const {p}=await call('state')
    if(p.job.status===status)return p.job.id
    await wait(100)
  }
  assert.fail('timeout waiting for '+status)
}
await run()
await until('approval')
await run()
const job=await until('proposal')
await call('apply',{job,accept:true})
await until('review')
await call('accept',{job})
await until('done')
assert.match(await call('read',{name:'demo.md'}),/TransformStation/)
console.log('HTTP smoke test passed')
