import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Station} from '../packages/core/station.ts'
import * as git from '../packages/workspace/git.ts'
import {mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

function setup(t:any){
  const dir=mkdtempSync(resolve('.test-'))
  const station=new Station(dir)
  t.after(()=>{station.db.close();rmSync(dir,{recursive:true,force:true})})
  const p=station.state().p
  const action=(op:string,d={})=>station.action({op,project:p.id,job:p.job?.id,...d})
  const run=async(connection='demo')=>{
    const {prompt}=await action('preview',{connection})
    await action('run',{connection,prompt,job:p.job.id})
  }
  const start=(auto=true)=>action('start',{agent:p.agents[0].id,text:'离线验证',connection:'demo',auto})
  const idle=async()=>{
    for(let i=0;i<200&&station.active.size;i++)await wait(50)
    assert.equal(station.active.size,0)
  }
  return {station,p,action,start,run,idle,dir}
}

test('plan, approval, proposed file, automatic review and acceptance',async t=>{
  const {p,start,run,action,idle,station}=setup(t)
  await start()
  await run()
  await idle()
  assert.equal(p.job.status,'approval')
  assert.equal(git.read(p.dir,'demo.md'),'')
  await run()
  await idle()
  assert.equal(p.job.status,'proposal')
  await action('apply',{accept:true})
  await idle()
  assert.equal(p.job.status,'review')
  assert.match(git.read(p.dir,'demo.md'),/TransformStation/)
  await action('accept')
  assert.equal(p.job.status,'done')
  assert.ok(station.state().cps.length>4)
  await action('commit',{title:'test'})
  assert.equal(git.status(p.dir),'')
})
test('snapshot includes untracked files, forks are isolated and sensitive files excluded',async t=>{
  const {station,p,action}=setup(t)
  git.write(p.dir,'src/file.ts','first')
  writeFileSync(join(p.dir,'.env'),'secret')
  const cp=station.save(p,'first')
  git.write(p.dir,'src/file.ts','second')
  const fork=station.projects.get(await action('fork',{id:cp.id,name:'branch'}))
  assert.equal(git.read(fork.dir,'src/file.ts'),'first')
  assert.equal(git.read(p.dir,'src/file.ts'),'second')
  const current=station.save(p,'second')
  const branch=(await action('branches'))[0]
  assert.match(await action('diff',{id:current.id,branch:branch.id,base:branch.checkpoint}),/second/)
  assert.equal(existsSync(join(fork.dir,'.env')),false)
  assert.match(await action('diff',{id:cp.id}),/first/)
  assert.throws(()=>git.write(p.dir,'../file.ts','x'))
  assert.throws(()=>git.write(p.dir,'.git/config','x'))
})
test('pause, restart, resume, allowlist, stale approval',async t=>{
  const {station,p,action,start,run,idle,dir}=setup(t)
  await start(false)
  await action('allow',{allowed:['codex']})
  await assert.rejects(run(),/白名单/)
  await action('allow',{allowed:['demo']})
  await assert.rejects(action('run',{connection:'demo',job:p.job.id,prompt:'old'}))
  await run()
  await wait(90)
  await action('pause')
  await idle()
  assert.ok(p.job.partial)
  assert.equal(p.job.status,'paused')
  p.job.status='running'
  station.store(p)
  const restarted=new Station(dir)
  assert.equal(restarted.state().p.job.status,'paused')
  assert.equal(restarted.state().p.job.partial,p.job.partial)
  restarted.db.close()
  p.job.status='paused'
  await run()
  await idle()
  assert.equal(p.job.status,'done')
})

test('parallel worktrees, dependency delivery and cycle guard',async t=>{
  const {station,p,action,idle}=setup(t)
  const base={agent:p.agents[0].id,goal:'test',after:[],connection:'demo'}
  await assert.rejects(action('plan',{nodes:[{...base,after:[0]}]}),/依赖/)
  await action('plan',{nodes:[base,base,{...base,after:[0,1]}]})
  assert.equal(station.active.size,2)
  assert.equal(p.graph.nodes[2].child,undefined)
  await idle()
  const children=p.graph.nodes.map((n:any)=>station.projects.get(n.child))
  assert.equal(new Set(children.map((c:any)=>c.dir)).size,3)
  assert.equal(children[2].job.history.length,3)
  assert.ok(children.every((c:any)=>c.job.status==='done'))
})
test('group chat pauses at connection boundary and sends only after confirmation',async t=>{
  const {p,action,run,idle}=setup(t)
  await action('agent',{...p.agents[0],connection:'demo'})
  await action('start',{agent:p.agents[0].id,text:'@Atlas @Echo test'})
  await run()
  await idle()
  assert.equal(p.job.status,'switch')
  assert.equal(p.job.agent,p.agents[2].id)
  const preview=await action('preview',{connection:'codex'})
  assert.match(preview.prompt,/本地演示/)
  await run()
  await idle()
  assert.equal(p.job.status,'done')
  assert.equal(p.job.history.length,2)
})
