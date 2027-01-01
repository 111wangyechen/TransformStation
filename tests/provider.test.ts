import {test} from 'node:test'
import assert from 'node:assert/strict'
import {adapters} from '../packages/providers/runtime.ts'

test('API adapter streams content, records usage and rejects incomplete output',async t=>{
  const k=process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY='test-only'
  t.after(()=>{if(k===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=k})
  let finish=true,output='',usage=''
  t.mock.method(globalThis,'fetch',async(url:string,request:any)=>{
    assert.equal(url,'https://api.deepseek.com/chat/completions')
    assert.equal(request.headers.Authorization,'Bearer test-only')
    assert.equal(JSON.parse(request.body).messages[0].content,'test')
    return new Response('data: {"choices":[{"delta":{"content":"测试"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":4}}\n\n'+(finish?'data: [DONE]\n\n':''))
  })
  const run={dir:'',prompt:'test',write:false,signal:new AbortController().signal,connection:{vendor:'deepseek',model:'test'},
    emit:(s:string)=>output+=s,event:(_:string,s:string)=>usage=s,session:()=>{}}
  await adapters.api.execute(run)
  assert.equal(output,'测试')
  assert.equal(JSON.parse(usage).total_tokens,4)
  finish=false
  await assert.rejects(adapters.api.execute(run),/中断/)
})
