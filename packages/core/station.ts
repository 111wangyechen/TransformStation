import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {mkdirSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import * as git from '../workspace/git.ts'
import {adapters,credential,endpoints,check} from '../providers/runtime.ts'

const uid=()=>randomUUID().slice(0,12)
function valid(s:any,n=1000){
  if(typeof s!=='string'||!s.trim()||s.length>n)throw Error('请检查输入内容和长度')
  return s.trim()
}
function get(items:any[],id:string){
  const x=items.find(i=>i.id===id)
  if(!x)throw Error('记录不存在')
  return x
}
const roles=['项目负责人','研发工程师','代码审查员','需求分析师','测试工程师']
const stages=['规划','开发','审查','讨论']
export class Station {
  root:string
  db:DatabaseSync
  notify:(id:string)=>void
  active=new Map<string,AbortController>()
  projects=new Map<string,any>()
  connections:any[]
  constructor(root:string,notify=(_id:string)=>{}){
    this.root=root
    this.notify=notify
    mkdirSync(join(root,'repos'),{recursive:true})
    this.db=new DatabaseSync(join(root,'station.sqlite'))
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,project TEXT,data TEXT); CREATE INDEX IF NOT EXISTS byproject ON events(project,seq); CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY,project TEXT,data TEXT); CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,data TEXT);')
    this.connections=[{id:'codex',name:'Codex · 本机登录',vendor:'codex',model:'CLI 默认'},{id:'demo',name:'本地演示',vendor:'demo',model:'离线模拟'},...this.rows('SELECT data FROM connections')]
    for(const p of this.rows('SELECT data FROM projects')){
      this.projects.set(p.id,p)
      if(['running','ready'].includes(p.job?.status)){
        p.job.status='paused'
        this.log(p,'system','服务重启，请核对文件和未完成的操作后继续')
      }
    }
    if(!this.projects.size)this.create('我的工作空间')
  }
  rows(sql:string,...args:any[]){
    return this.db.prepare(sql).all(...args).map((x:any)=>JSON.parse(x.data))
  }
  create(name:string,source='',from?:any,cp?:any){
    const id=uid(),dir=join(this.root,'repos',id)
    const p:any={id,name,dir,agents:roles.map((role,i)=>({id:uid(),name:['Atlas','Forge','Echo','Sage','Nova'][i],role,connection:'codex',instructions:'',write:i===1})),allowed:['codex','demo'],memory:'',jobs:[],job:null}
    if(cp){
      git.fork(from.dir,dir,id,cp.hash)
      Object.assign(p,structuredClone(cp.state),{parent:from.id,parentCP:cp.id,allowed:[...from.allowed]})
      if(p.job){
        if(!['proposal','approval','review','switch'].includes(p.job.status))p.job.status='paused'
        p.job.threads={}
      }
    }else git.init(dir,source)
    this.projects.set(id,p)
    this.log(p,'system',cp?'从 '+from.name+' · '+cp.title+' 创建独立分支':'工作空间已就绪')
    this.save(p,'初始版本')
    return id
  }
  store(p:any){
    this.db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?)').run(p.id,JSON.stringify(p))
  }
  log(p:any,type:string,text:string,extra:any={}){
    const data=JSON.stringify({type,text,at:Date.now(),job:p.job?.id,...extra})
    this.db.exec('BEGIN IMMEDIATE')
    try{
      this.store(p)
      this.db.prepare('INSERT INTO events(project,data) VALUES(?,?)').run(p.id,data)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    this.notify(p.id)
  }
  save(p:any,title:string){
    const id=uid(),snap=git.snapshot(p.dir,id)
    const state={agents:p.agents,team:p.team,memory:p.memory,jobs:p.jobs,job:p.job}
    const cp={id,title,at:Date.now(),...snap,state,seq:this.db.prepare('SELECT max(seq) n FROM events WHERE project=?').get(p.id)?.n}
    this.db.prepare('INSERT INTO checkpoints VALUES(?,?,?)').run(id,p.id,JSON.stringify(cp))
    this.log(p,'checkpoint',title,{checkpoint:id})
    return cp
  }
  cp(p:any,id:string){
    const row=this.rows('SELECT data FROM checkpoints WHERE id=? AND project=?',id,p.id)[0]
    if(!row)throw Error('恢复点不存在')
    return row
  }
  family(p:any){
    const root=(node:any)=>{
      while(node.parent)node=this.projects.get(node.parent)
      return node.id
    }
    return [...this.projects.values()].filter(node=>root(node)===root(p))
  }
  state(id?:string){
    const p=this.projects.get(id!)||[...this.projects.values()][0]
    const events=this.db.prepare('SELECT seq,data FROM events WHERE project=? ORDER BY seq DESC LIMIT 300').all(p.id).reverse().map((x:any)=>({seq:x.seq,...JSON.parse(x.data)}))
    const cps=this.db.prepare("SELECT id,json_extract(data,'$.title') title,json_extract(data,'$.at') at,json_extract(data,'$.hash') hash FROM checkpoints WHERE project=? ORDER BY rowid DESC").all(p.id)
    const graph=p.graph?.nodes.map((node:any)=>({...node,status:this.projects.get(node.child)?.job?.status||node.status}))
    return {p,graph,events,cps,projects:[...this.projects.values()].map(({id,name,parent,job})=>({id,name,parent,status:job?.status})),connections:this.connections.map(({secret,...c})=>({...c,configured:!!secret||!!process.env[c.vendor.toUpperCase()+'_API_KEY']||['codex','demo'].includes(c.vendor)})),vendors:Object.keys(endpoints)}
  }
  plan(p:any,d:any){
    if(p.graph&&!p.graph.closed)throw Error('请先结束已有工作流')
    if(!Array.isArray(d.nodes)||!d.nodes.length||d.nodes.length>8)throw Error('每次安排 1–8 个任务')
    const nodes=d.nodes.map((n:any,i:number)=>{
      const a=get(p.agents,n.agent)
      const connection=n.connection||a.connection
      get(this.connections,connection)
      if(!p.allowed.includes(connection))throw Error('连接未加入白名单')
      if(!Array.isArray(n.after)||!n.after.every((x:number)=>Number.isInteger(x)&&x>=0&&x<i))throw Error('依赖只能指向前面的任务')
      return {goal:valid(n.goal,2000),agent:a.id,connection,after:n.after,status:'queued'}
    })
    const cp=this.save(p,'并行工作流基线')
    p.graph={nodes,base:cp.id,connection:nodes[0].connection}
    this.log(p,'system','已确认工作流，共 '+nodes.length+' 项')
    this.dispatch(p)
  }
  dispatch(p:any){
    const graph=p.graph
    if(!graph||graph.closed||graph.paused)return
    const cp=this.cp(p,graph.base)
    for(const [i,n] of graph.nodes.entries()){
      if(n.child||n.status!=='queued')continue
      const parents= n.after.map((x:number)=>this.projects.get(graph.nodes[x].child))
      if(!parents.every((a:any)=>a?.job?.status==='done'))continue
      if(graph.nodes.filter((m:any)=>this.active.has(m.child)).length>=3)break
      try{
        if(!p.allowed.includes(n.connection))throw Error('连接不在白名单中')
        const child=this.projects.get(this.create(p.name.slice(0,28)+' / '+(i+1)+' '+n.goal.slice(0,18),'',p,cp))
        n.child=child.id
        child.owner=p.id
        const a=get(child.agents,n.agent)
        const history=parents.map((q:any)=>({author:q.name,stage:'上游交付摘要',text:q.job.history.at(-1)?.text||'无输出'}))
        child.job={id:uid(),team:[a.id,a.id,a.id],stage:1,agent:a.id,connection:n.connection,override:n.connection,history,goal:n.goal,threads:{},partial:'',status:'preview',single:true}
        this.log(child,'user',n.goal,{agent:a.id})
        this.log(p,'system','分派至 '+child.name)
        if(n.connection===graph.connection&&!parents.some((q:any)=>q.job.connection!==n.connection))void this.execute(child,n.connection,'')
      }catch(e:any){
        n.status='paused'
        this.log(p,'error','分派失败 '+e.message)
      }
    }
  }
  next(p:any){
    if(p.owner){
      const owner=this.projects.get(p.owner)
      if(owner?.graph?.nodes.some((n:any)=>n.child===p.id)){
        this.notify(owner.id)
        this.dispatch(owner)
      }
    }
  }
  context(p:any,connection:string,attachment:string){
    const j=p.job,a=get(p.agents,j.agent),c=get(this.connections,connection)
    if(!p.allowed.includes(connection))throw Error('此接入方式不在项目白名单')
    const write=j.stage===1&&a.write
    const parts=[
      '角色 '+a.role+' '+a.name+'。'+a.instructions,
      '阶段 '+stages[j.stage]+'。'+[
        '请生成执行方案，写明步骤、风险与验收标准，等待确认，不修改文件。',
        '按已批准方案执行开发，说明变更、测试结果、遗留风险。',
        '根据交付物审查，列出问题和验收证据。未验证的结果请明确标注。',
        '参与讨论，只读回答用户。'
      ][j.stage],
      '项目记忆\n'+p.memory,'用户任务\n'+j.goal,
      ...j.history.slice(-12).map((m:any)=>m.author+' ['+m.stage+']\n'+m.text.slice(-9000)),
      j.partial?'中断前输出，核对工作区后继续，避免重复执行\n'+j.partial.slice(-5000):'',
      attachment?'用户选定的文件或补充信息\n'+attachment:'',
      write&&c.vendor!=='codex'?'如需改动，请每次只输出一个文件的完整内容，格式 <file path="相对路径">文件内容</file>，等待用户确认。不要声称已写入或已运行命令。':'',
      c.vendor==='codex'?'仅在当前项目目录操作，遵循 AGENTS.md。不得推送、发布、提交或执行破坏性命令。':'只能依据提供的内容，不能访问本地文件或执行命令。'
    ]
    return {prompt:parts.filter(Boolean).join('\n\n'),write,agent:a,connection:c}
  }
  advance(p:any){
    const j=p.job
    if(j.single){j.status='done';return}
    if(j.stage===3&&j.inbox?.length){
      j.agent=j.inbox.shift()
      const target=j.override||get(p.agents,j.agent).connection
      j.status=target===j.connection&&p.allowed.includes(target)?'ready':'switch'
      return
    }
    if(j.stage>=2){j.status=j.stage===3?'done':'review';return}
    const next=get(p.agents,j.team[++j.stage])
    j.agent=next.id
    j.status=j.stage===1?'approval':(j.override||next.connection)===j.connection&&p.allowed.includes(j.connection)?'ready':'switch'
  }
  async execute(p:any,connection:string,attachment:string,fresh=false){
    const j=p.job,ctx=this.context(p,connection,attachment)
    const {agent,write,prompt}=ctx
    const controller=new AbortController()
    this.active.set(p.id,controller)
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(600000)])
    const run=uid(),start=Date.now(),stage=stages[j.stage]
    const event=(type:string,text:string)=>this.log(p,type,text,{run,agent:agent.id,connection})
    try{
      if(j.connection!==connection){
        this.save(p,'切换前 · '+stage)
        j.threads={}
      }
      j.connection=connection
      j.status='running'
      if(attachment)j.history.push({author:'用户',stage:'补充',text:attachment})
      if(j.partial)j.history.push({author:agent.name,stage:'中断',text:j.partial})
      j.partial=''
      event('start',agent.name+' · '+stage+' · '+ctx.connection.name)
      const adapter=adapters[ctx.connection.vendor]||adapters.api
      await adapter.execute({dir:p.dir,connection:ctx.connection,prompt,thread:fresh?undefined:j.threads[agent.id],write,signal,event,
        session:id=>{j.threads[agent.id]=id;this.store(p)},
        emit:text=>{
          if(j.partial.length+text.length>160000)throw Error('超出本轮输出限制')
          j.partial+=text;this.store(p);this.notify(p.id)
        }})
      signal.throwIfAborted()
      if(!j.partial.trim())throw Error('未收到有效回复')
      const output=j.partial
      j.history.push({author:agent.name,stage,text:output})
      j.partial=''
      event('answer',output)
      const proposal=write&&ctx.connection.vendor!=='codex'&&output.match(/<file path="([^"]+)">([\s\S]*?)<\/file>/)
      if(proposal){
        j.proposal={name:proposal[1],content:proposal[2]}
        j.status='proposal'
      }else this.advance(p)
      this.log(p,'end','本轮结束',{run,elapsed:Date.now()-start,connection})
      this.save(p,agent.name+' · '+stage)
    }catch(e:any){
      j.status='paused'
      event('error',controller.signal.aborted?'已暂停，请核对当前进度':String(e.message).slice(0,1200))
      try{this.save(p,'中断 · '+agent.name)}catch{event('error','文件快照失败，已保存任务状态')}
    }finally{this.active.delete(p.id);this.next(p)}
    if(j.status==='ready')void this.execute(p,j.connection,'')
  }
  async action(d:any):Promise<any>{
    if(d.op==='connect'){
      const vendor=d.vendor
      if(!Object.hasOwn(endpoints,vendor))throw Error('不支持的接口')
      const c={id:uid(),name:valid(d.name,60),model:valid(d.model,100),vendor,secret:d.key?credential(valid(d.key,500)):null}
      this.db.prepare('INSERT INTO connections VALUES(?,?)').run(c.id,JSON.stringify(c))
      this.connections.push(c)
      return c.id
    }
    if(d.op==='create')return this.create(valid(d.name,60),d.source?.trim())
    if(d.op==='check')return check(get(this.connections,d.connection))
    const p=this.projects.get(d.project)
    if(!p)throw Error('项目不存在')
    const j=p.job
    if(d.op==='graphPause'){
      if(!p.graph)throw Error('没有工作流')
      p.graph.paused=true
      for(const n of p.graph.nodes)this.active.get(n.child)?.abort()
      this.log(p,'system','工作流已暂停')
      return
    }
    if(d.op==='pause'){this.active.get(p.id)?.abort();return}
    if(d.op==='files')return {names:git.files(p.dir),status:git.status(p.dir)}
    if(d.op==='read')return git.read(p.dir,valid(d.name))
    if(d.op==='branches'){
      return this.family(p).filter(node=>node.id!==p.id).map(node=>{
        const row=this.db.prepare('SELECT id FROM checkpoints WHERE project=? ORDER BY rowid DESC LIMIT 1').get(node.id)
        return {id:node.id,name:node.name,checkpoint:row?.id}
      })
    }
    if(d.op==='diff'){
      const cp=this.cp(p,d.id)
      const base=d.branch?get(this.family(p),d.branch):p
      return git.diff(p.dir,d.base?this.cp(base,d.base).hash:cp.base,cp.hash)
    }
    if(d.op==='search')return this.rows('SELECT data FROM events WHERE project=? AND json_extract(data,\'$.text\') LIKE ? ORDER BY seq DESC LIMIT 50',p.id,'%'+valid(d.text,120)+'%')
    if(this.active.has(p.id))throw Error('请先暂停当前任务')
    if(d.op==='plan'){this.plan(p,d);return}
    if(d.op==='graphResume'&&p.graph){
      p.graph.paused=false
      for(const n of p.graph.nodes)if(!n.child)n.status='queued'
      this.store(p);this.dispatch(p);return
    }
    if(d.op==='graphClose'&&p.graph){
      if(p.graph.nodes.some((n:any)=>this.active.has(n.child)))throw Error('请先暂停工作流')
      p.graph.closed=true
      this.log(p,'system','工作流已归档，分支仍可独立使用')
      return
    }
    if(d.op==='fork')return this.create(valid(d.name,60),'',p,this.cp(p,d.id))
    if(d.op==='save'){this.save(p,valid(d.title,100));return}
    if(d.op==='commit'){
      const cp=this.save(p,'提交前')
      const hash=git.commit(p.dir,cp.hash,valid(d.title,180))
      this.log(p,'system','本地提交 '+hash.slice(0,9))
      return hash
    }
    if(d.op==='memory'){p.memory=String(d.text).slice(0,12000);this.log(p,'system','已更新项目记忆');return}
    if(d.op==='allow'){
      for(const id of d.allowed)get(this.connections,id)
      p.allowed=d.allowed
      this.log(p,'system','已更新项目接入白名单');return
    }
    if(d.op==='team'){
      for(const id of [d.developer,d.reviewer])get(p.agents,id)
      p.team={developer:d.developer,reviewer:d.reviewer}
      this.log(p,'system','已更新默认研发团队');return
    }
    if(d.op==='agent'){
      const a=d.id?get(p.agents,d.id):{id:uid()}
      get(this.connections,d.connection)
      if(!p.allowed.includes(d.connection))throw Error('请先在模型中心允许该连接')
      Object.assign(a,{name:valid(d.name,32),role:valid(d.role,80),instructions:String(d.instructions||'').slice(0,2000),connection:d.connection,write:!!d.write})
      if(!d.id)p.agents.push(a)
      this.log(p,'system','已配置 '+a.name);return
    }
    if(d.op==='start'){
      if(p.owner&&this.projects.get(p.owner)?.graph?.nodes.some((n:any)=>n.child===p.id)&&!this.projects.get(p.owner).graph.closed)throw Error('请先在原项目结束工作流')
      if(j&&!['done','cancelled'].includes(j.status))throw Error('请先完成或取消当前任务')
      const a=get(p.agents,d.agent)
      const team=[a.id,d.developer||p.team?.developer||p.agents[1].id,d.reviewer||p.team?.reviewer||p.agents[2].id]
      for(const id of team)get(p.agents,id)
      const connection=d.connection||a.connection
      get(this.connections,connection)
      if(!p.allowed.includes(connection))throw Error('请先允许此接入方式')
      const goal=valid(d.text,12000)
      const inbox=d.auto?[]:p.agents.filter((member:any)=>member.id!==a.id&&goal.includes('@'+member.name)).map((member:any)=>member.id)
      if(j)p.jobs.push({goal:j.goal,id:j.id,status:j.status})
      p.job={id:uid(),goal,agent:a.id,team,stage:d.auto?0:3,status:'preview',connection,override:d.connection||'',history:d.reply&&j?[{author:'用户',stage:'上轮',text:j.goal},...j.history].slice(-8):[],threads:d.reply&&j?.connection===connection?j.threads:{},partial:''}
      p.job.inbox=inbox
      this.log(p,'user',goal,{agent:a.id,recipients:[a.id,...inbox]})
      return
    }
    if(!j)throw Error('没有当前任务')
    if(['accept','apply','revise','cancel'].includes(d.op)&&d.job!==j.id)throw Error('任务已变更，请刷新')
    if(d.op==='cancel'){j.status='cancelled';this.log(p,'system','任务已取消');return}
    if(d.op==='accept'&&j.status==='review'){j.status='done';this.save(p,'用户验收');return}
    if(d.op==='revise'&&j.status==='review'){
      j.stage=1;j.agent=j.team[1];j.status='approval'
      j.history.push({author:'用户',stage:'返工',text:valid(d.text)})
      this.log(p,'user',d.text);return
    }
    if(d.op==='apply'&&j.status==='proposal'){
      if(d.accept){
        this.save(p,'写入前')
        git.write(p.dir,j.proposal.name,j.proposal.content)
      }
      const text=(d.accept?'已写入 ':'已跳过 ')+j.proposal.name
      j.history.push({author:'用户',stage:'文件确认',text})
      this.log(p,'tool',text)
      j.proposal=null;this.advance(p);this.save(p,text)
      this.next(p)
      if(j.status==='ready')void this.execute(p,j.connection,'')
      return
    }
    if(!['paused','approval','switch','preview','ready'].includes(j.status))throw Error('当前状态不能执行')
    const attachment=String(d.attachment||'').slice(0,66000)
    const ctx=this.context(p,d.connection,attachment)
    if(d.op==='preview')return {prompt:ctx.prompt,write:ctx.write}
    if(d.op!=='run'||d.job!==j.id||d.prompt!==ctx.prompt)throw Error('任务状态已更新，请重新预览')
    if(j.status==='approval')this.save(p,'方案已确认')
    void this.execute(p,d.connection,attachment,!!d.fresh)
  }
}
