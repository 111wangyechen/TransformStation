import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'

test('render all views and escape project, agent and message text',async()=>{
  const hostile='<script>alert(1)</script>'
  const agents=Array.from({length:5},(_,i)=>({id:String(i),name:hostile,connection:'demo'}))
  const p={agents,allowed:['demo'],name:'Project',id:'p',jobs:[],memory:hostile,dir:'test'}
  const state={p,projects:[p],connections:[{name:'Demo',id:'demo'}],events:[{type:'user',text:hostile,at:0}],cps:[]}
  const el={content:'test',addEventListener(){}}
  const context={document:{querySelector:()=>el,addEventListener(){}},localStorage:{},EventSource:class{},fetch:async()=>({json:async()=>({data:state})})}
  const code=readFileSync('apps/web/app.js','utf8')
  const rendered=await runInNewContext(code+'\n;(async()=>{await refresh(); const result=[page()]; j={goal:"test",status:"approval",team:["0","1","2"],stage:1};for(view of Object.keys(icons).slice(0,-1))result.push(page());return result})()',context)
  assert.equal(rendered.length,8)
  assert.ok(rendered.every((page:string)=>!page.includes('<script>')))
  assert.match(rendered[0],/离线体验/)
  assert.match(rendered[1],/确认方案与执行/)
})
