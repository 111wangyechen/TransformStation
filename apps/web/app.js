const $=q=>document.querySelector(q), token=$('meta[name=station]').content
let state,p,j,view='对话中心',project=localStorage.project||'',seq=0,timer,toastTimer,mode='auto',agent='',conn='',draft=''
const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icons={
 '对话中心':'M4 4h16v12H9l-5 4z M8 9h8M8 12h4',
 '任务看板':'M3 4h18v16H3z M9 4v16M15 4v16',
 'Agent 团队':'M14 20v-2a5 5 0 0 0-10 0v2M9 4a3 3 0 1 0 .1 0M16 5a3 3 0 0 1 0 6M17 13q4 1 4 7',
 '项目记忆':'M12 6Q6 3 2 5v14q4-2 10 1 6-3 10-1V5q-4-2-10 1v14',
 '文件与版本':'M6 3v13M6 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4M6 14q12 0 12-7M18 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
 '模型中心':'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
 '活动记录':'M3 12h4l3-8 4 16 3-8h4',
 'spark':'M12 3q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9zM19 1v6M16 4h6'}
const icon=k=>'<svg viewBox="0 0 24 24"><path d="'+icons[k]+'"/></svg>'
const btn=(act,title,id='',cls='')=>'<button type="button" data-act="'+act+'" data-id="'+h(id)+'" class="'+cls+'">'+title+'</button>'
const options=(arr,selected)=>arr.map(i=>'<option value="'+h(i.id)+'" '+(i.id===selected?'selected':'')+'>'+h(i.name)+'</option>').join('')
const when=t=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
const who=id=>p.agents.find(a=>a.id===id)||{}
const connection=id=>state.connections.find(a=>a.id===id)||{}
const allowed=()=>state.connections.filter(c=>p.allowed.includes(c.id))
const avatar=a=>'<span class="avatar a'+p.agents.indexOf(a)%5+'">'+h(a.name?.[0])+'</span>'
const status={queued:'等待上游',running:'执行中',paused:'已暂停',approval:'待确认方案',preview:'待发送',switch:'待确认切换',ready:'待继续',proposal:'待确认文件',done:'已完成',review:'待验收',cancelled:'已取消'}
const available=()=>!j||['done','cancelled'].includes(j.status)
function toast(text){
  clearTimeout(toastTimer)
  $('#toast').hidden=false;$('#toast').textContent=text
  toastTimer=setTimeout(()=>$('#toast').hidden=true,4200)
}
function fail(e){
  if($('dialog').open)$('#modal .error').textContent=e.message
  else toast(e.message)
}
async function api(op,args={}){
  const r=await fetch('/api',{method:'POST',headers:{'x-station':token,'Content-Type':'application/json'},body:JSON.stringify({project,op,job:j?.id,...args})})
  if(r.status===404||r.status===403){location.reload();return}
  const {error,data}=await r.json()
  if(error)throw Error(error)
  return data
}
function modal(title,html,submit,action){
  const form=$('#modal')
  form.oninput=null
  form.innerHTML='<h2>'+h(title)+'</h2>'+html+'<div class="error"></div><div class="row divider"><span class="push"></span>'+btn('close','关闭')+(submit?'<button class="primary">'+submit+'</button>':'')+'</div>'
  form.onsubmit=async e=>{
    e.preventDefault()
    if(!action)return
    const button=form.querySelector('.primary')
    button.disabled=true
    try{
      const fd=new FormData(form)
      await action(Object.fromEntries(fd),fd)
      $('dialog').close()
      await refresh()
    }catch(err){fail(err)}
    finally{button.disabled=false}
  }
  $('dialog').showModal()
}
function member(a){
  return btn('agent',avatar(a)+'<span>'+h(a.name)+'<small>'+h(a.role)+'</small></span><span class="push"></span><small>'+h(connection(a.connection).vendor)+'</small>',a.id,'member')
}
function checkpoint(c){
  return '<div class="divider"><h3>'+h(c.title)+'</h3><small>'+when(c.at)+' · '+h(c.hash.slice(0,7))+'</small><div class="row">'+btn('diff','查看差异',c.id,'subtle')+btn('fork','创建分支',c.id,'subtle')+'</div></div>'
}
function item(e){
  if(['tool','usage'].includes(e.type))return '<details><summary>'+when(e.at)+' · '+(e.type==='tool'?'工具记录':'用量')+'</summary><pre>'+h(e.text)+'</pre></details>'
  if(e.type==='end')return ''
  if(['system','checkpoint','start'].includes(e.type))return '<small>'+when(e.at)+'　'+(e.type==='checkpoint'?'恢复点 · ':'')+h(e.text)+'</small>'
  return '<article class="card '+e.type+'"><small>'+h(who(e.agent).name&&e.type!=='user'?who(e.agent).name:e.type==='user'?'你':'系统')+' · '+when(e.at)+'</small><div class="text">'+h(e.text)+'</div></article>'
}
const templates=[
 ['需求分析','梳理目标与验收标准','帮我分析当前项目的需求，整理边界条件和可验证的验收标准。','项目记忆'],
 ['实现功能','规划、开发与审查','为当前项目开发一个新功能，先给出实施方案。功能需求如下\n','模型中心'],
 ['离线体验','走一遍协作流程','创建演示文档并审查交付结果。','文件与版本']]
function chat(){
  const welcome='<div class="hero"><div class="icon">'+icon('spark')+'</div><h1>今天想和团队完成什么？</h1><p>从一个目标开始，让不同的 Agent 接力规划、开发和审查。</p><div class="templates">'+templates.map(([title,desc,,k],i)=>btn('template','<div class="row">'+icon(k)+title+'</div><small>'+desc+'</small>',i)).join('')+'</div></div>'
  const feed=!j?welcome:state.events.map(item).join('')+(j.partial?'<div class="card text">'+h(j.partial)+'</div>':'')
  const actions={running:btn('pause','暂停'),proposal:btn('proposal','检查文件','','primary'),review:btn('revise','返工')+btn('accept','验收完成','','primary')}
  const composer=available()?'<div class="composer"><textarea id="draft" placeholder="描述任务，或输入 @ 选择团队成员…" maxlength="12000">'+h(draft)+'</textarea><div class="row"><select id="mode">'+options([{id:'auto',name:'自动团队'},{id:'manual',name:'自由协作'}],mode)+'</select><select id="agent">'+options(p.agents,agent)+'</select><select id="conn"><option value="">按角色配置</option>'+options(allowed(),conn)+'</select><span class="push"></span>'+btn('start','预览发送 ↗','','primary')+'</div>'+(mode==='manual'&&j?'<label><input type="checkbox" id="reply" checked> 引用上轮上下文</label>':'')+'</div>':
    '<div class="card"><div class="row"><span class="badge">'+status[j.status]+'</span>'+h(who(j.agent).name)+'<span class="push"></span>'+(j.status!=='running'?btn('cancel','取消任务'):'')+(actions[j.status]||btn('preview',j.status==='approval'?'确认方案与执行':'继续 / 切换模型','','primary'))+'</div></div>'
  return '<div class="layout"><div class="stack content"><div class="row"><h2>项目会话</h2><span class="badge">'+(mode==='auto'?'自动团队':'自由协作')+'</span><span class="push"></span>'+btn('search','搜索记录','','subtle')+'</div><div class="feed">'+feed+'</div>'+composer+'</div><div class="stack side"><div class="card"><div class="row"><h2>Agent 团队</h2><span class="push"></span>'+btn('agent','＋ 添加','','subtle')+'</div>'+p.agents.map(member).join('')+'</div><div class="card"><div class="row"><h2>最近恢复点</h2><span class="push"></span>'+btn('nav','全部','文件与版本','subtle')+'</div>'+state.cps.slice(0,3).map(checkpoint).join('')+'</div></div></div>'
}
function workflow(){
  if(!p.graph||p.graph.closed)return '<div class="card"><h2>并行工作流</h2><p>按依赖调度多个 Agent，每个任务使用独立的 Git 工作区。</p>'+btn('plan','编排任务')+'</div>'
  return '<div class="card"><div class="row"><h2>并行工作流</h2><span class="push"></span>'+btn('graphPause','全部暂停')+btn('graphResume','调度待办')+btn('graphClose','结束工作流')+'</div>'+state.graph.map((n,i)=>'<div class="divider"><div class="row"><b>'+Number(i+1)+' · '+h(who(n.agent).name)+'</b><span class="badge">'+status[n.status]+'</span><span class="push"></span>'+(n.child?btn('open','进入分支',n.child):'')+'</div><p>'+h(n.goal)+'</p><small>'+h(connection(n.connection).name)+' · '+(n.after.length?'依赖 '+n.after.map(x=>x+1).join(', '):'独立任务')+'</small></div>').join('')+'</div>'
}
function editor(){
  modal('编排并行工作流','<p>每项从当前快照建立独立分支。仅传递上游摘要，不自动合并代码。首个连接下的任务会自动执行，其他连接需进入分支确认。</p><div id="nodes"></div>'+btn('node','＋ 任务')+'<p class="line">确认后可写成员能修改工作区。项目记忆和任务内容将发给所选连接，API 可能计费。</p>','确认并启动',async()=>{
    const nodes=[...document.querySelectorAll('#nodes section')].map(el=>({
      goal:el.querySelector('input').value,agent:el.querySelector('.memberId').value,
      connection:el.querySelector('.route').value,
      after:[...el.querySelectorAll('input:checked')].map(x=>Number(x.value))
    }))
    await api('plan',{nodes})
  })
  addNode()
}
function addNode(){
  const n=$('#nodes').children.length
  if(n===8)return
  $('#nodes').insertAdjacentHTML('beforeend','<section class="divider"><input required placeholder="任务 '+(n+1)+' 的目标"><div class="row line"><select class="memberId">'+options(p.agents.map(a=>({...a,name:a.name+(a.write?' · 可写':' · 只读')})),p.agents[1].id)+'</select><select class="route">'+options(allowed(),conn)+'</select></div><div class="row">'+Array.from({length:n},(_,i)=>'<label><input type="checkbox" value="'+i+'">依赖 '+(i+1)+'</label>').join('')+'</div></section>')
}
function page(){
  if(view==='对话中心')return chat()
  const heading='<h1>'+view+'</h1>'
  let body=''
  if(view==='Agent 团队')body='<p>点击成员修改角色、模型和写入权限。</p><div class="grid">'+p.agents.map(a=>'<div class="card">'+member(a)+'<p>'+h(a.instructions||'使用默认阶段指令')+'</p><small>'+h(connection(a.connection).name)+' · '+(a.write?'开发阶段可写':'只读')+'</small></div>').join('')+'</div>'+btn('agent','＋ 添加成员')
  if(view==='任务看板')body='<div class="row">'+btn('nav','返回会话','对话中心','primary')+btn('new','独立工作空间')+'</div>'+(j?'<div class="card task"><span class="badge">'+status[j.status]+'</span><h2 class="line">'+h(j.goal)+'</h2><div class="row line">'+(j.stage===3?'讨论 · '+h(who(j.agent).name):['规划','开发','审查'].map((s,i)=>'<div class="step '+(i===j.stage?'active':'')+'">'+s+' · '+h(who(j.team[i]).name)+'</div>').join(''))+'</div></div>':'<p>暂无任务，从项目会话开始。</p>')+p.jobs.slice().reverse().map(t=>'<div class="card">'+status[t.status]+'　'+h(t.goal)+'</div>').join('')
  if(view==='项目记忆')body='<div class="card"><h2>共享项目说明</h2><p>会随任务发送至已选模型。请勿写入密钥或敏感数据。</p><textarea rows="14" id="memory" maxlength="12000">'+h(p.memory)+'</textarea>'+btn('memory','保存记忆','','primary')+'</div>'
  if(view==='文件与版本')body='<div class="card"><h2>本地工作目录</h2><p class="path">'+h(p.dir)+'</p><div class="row">'+btn('files','查看文件')+btn('commit','本地提交')+btn('save','保存恢复点','','primary')+'</div></div><div class="card"><h2>恢复时间线</h2><p>从任意节点创建独立 Git 分支，原工作区保持不变。</p>'+state.cps.map(checkpoint).join('')+'</div>'
  if(view==='模型中心')body='<div class="row">'+btn('connect','＋ 添加 API','','primary')+btn('allow','项目白名单')+'</div><div class="grid">'+state.connections.map(c=>'<div class="card"><span class="badge">'+(p.allowed.includes(c.id)?'项目可用':'项目禁用')+'</span><h2 class="line">'+h(c.name)+'</h2><p>'+h(c.vendor)+' · '+h(c.model)+'</p>'+btn('check','检测连接',c.id)+'</div>').join('')+'</div><p>Codex 复用本机官方登录。API 独立计费，新增连接需加入项目白名单。仅使用厂商允许的接入方式。</p>'
  if(view==='活动记录')body='<div class="row">'+btn('search','搜索全部事件')+'<span class="muted">最近 300 条事件 · '+state.events.filter(e=>e.type==='end').length+' 轮完成</span></div>'+state.events.slice().reverse().map(e=>e.type==='end'?'<small>'+when(e.at)+' · 耗时 '+(e.elapsed/1000).toFixed(1)+' 秒</small>':item(e)).join('')
  if(view==='Agent 团队')body+=btn('team','设置开发与审查分工')
  return '<div class="stack">'+heading+(p.owner?btn('open','返回上级项目',p.owner):'')+body+(view==='任务看板'?workflow():'')+'</div>'
}
async function refresh(){
  const n=++seq,s=await api('state')
  if(n!==seq)return
  state=s;p=s.p;j=p.job;project=localStorage.project=p.id
  if(!who(agent).id)agent=p.agents[0].id
  if(!p.allowed.includes(conn))conn=''
  $('#project').innerHTML=options(s.projects,p.id)
  $('nav').innerHTML=Object.keys(icons).slice(0,-1).map(k=>btn('nav',icon(k)+k,k,k===view?'selected':'')).join('')
  $('#crumb').innerHTML=h(p.name)+'　<span class="muted">/　'+view+'</span>'
  const old=$('.feed'),top=old&&old.scrollHeight-old.scrollTop-old.clientHeight>80?old.scrollTop:null
  $('#page').innerHTML=page()
  const feed=$('.feed')
  if(feed)feed.scrollTop=top??feed.scrollHeight
}
async function preview(){
  const def=j.status==='paused'?j.connection:j.override||who(j.agent).connection
  const id=j.id,proj=project
  const opts=allowed()
  if(!opts.length)throw Error('请先配置项目白名单')
  const audience=[j.agent,...(j.inbox||[])].map(id=>who(id).name).join(' → ')
  modal(status[j.status]+' · '+audience,'<label>执行连接<select name="connection">'+options(opts,def)+'</select></label><label>补充信息或文件内容<textarea name="attachment" maxlength="66000"></textarea></label>'+btn('attach','附加工作区文本文件')+'<label><input name="fresh" type="checkbox"> 忽略原生线程，使用工作台记忆重新开始</label><h3>发送内容预览</h3><pre id="preview"></pre><small id="notice"></small>',j.status==='approval'?'确认方案并执行':'确认发送',async d=>{
    if(project!==proj)throw Error('工作空间已变更')
    await api('run',{...d,job:id,prompt:$('#preview').textContent})
  })
  let revision=0
  const update=async()=>{
    const version=++revision
    const d=Object.fromEntries(new FormData($('#modal')))
    const r=await api('preview',d)
    if(version!==revision)return
    $('#preview').textContent=r.prompt
    $('#notice').textContent=(d.connection==='codex'?'Codex 可读取本机项目、使用本机配置的工具和原生线程。'+(r.write?'本轮允许写入项目并执行命令。':'本轮为只读。'):d.connection==='demo'?'离线模拟，不调用模型。':'将向所选 API 发送以上内容，按厂商规则计费。')+(j.stage===1?' 同一连接的审查将自动开始。':'')
  }
  $('#modal').oninput=()=>update().catch(fail)
  await update()
}
const label=(title,name,value='',type='text')=>'<label>'+title+'<input name="'+name+'" type="'+type+'" value="'+h(value)+'" required></label>'
async function act(op,id){
  if(op==='open'){project=id;view='任务看板';draft='';agent='';conn='';await refresh();return}
  if(op==='plan')return editor()
  if(op==='node')return addNode()
  if(['graphPause','graphResume','graphClose'].includes(op))await api(op)
  if(op==='menu')return $('aside').classList.toggle('open')
  if(op==='close')return $('dialog').close()
  if(op==='nav'){view=id;$('aside').classList.remove('open');await refresh();return}
  if(op==='new')return modal('新建工作空间',label('项目名称','name')+'<label>本机 Git 仓库路径（可选）<input name="source"></label><small>只导入当前分支的已提交版本。留空创建独立仓库。</small>','创建',async d=>{project=await api('create',d);view='对话中心';draft='';conn=''})
  if(op==='template'){
    mode=id==='0'?'manual':'auto';agent=p.agents[id==='0'?3:0].id
    draft=templates[id][2];conn=id==='2'?'demo':''
    await refresh();$('#draft').focus();return
  }
  if(op==='start'){
    const mention=p.agents.find(a=>draft.startsWith('@'+a.name))
    const data={text:draft,auto:!mention&&mode==='auto',agent:mention?.id||agent,connection:conn,reply:!!$('#reply')?.checked}
    await api('start',data);draft='';await refresh();return preview()
  }
  if(op==='preview')return preview()
  if(op==='attach'){
    const files=await api('files')
    const s=document.createElement('select')
    s.innerHTML='<option value="">选择文件</option>'+files.names.map(f=>'<option>'+h(f)+'</option>').join('')
    s.onchange=async()=>{try{
      const el=$('[name=attachment]')
      el.value+='\n'+s.value+'\n'+await api('read',{name:s.value})
      el.dispatchEvent(new Event('input',{bubbles:true}));s.remove()
    }catch(e){fail(e)}}
    $('#modal [data-act=attach]').after(s);return
  }
  if(op==='proposal'){
    const f=j.proposal
    let before=''
    try{before=await api('read',{name:f.name})}catch{}
    return modal('确认写入 '+f.name,'<p>将覆盖指定文件。写入前自动保存恢复点。</p><details><summary>原内容</summary><pre>'+h(before)+'</pre></details><pre>'+h(f.content)+'</pre>'+btn('skip','跳过写入'),'确认写入',()=>api('apply',{accept:true}))
  }
  if(op==='skip'){await api('apply',{accept:false});$('dialog').close()}
  if(op==='cancel'&&!confirm('取消当前任务？已生成的文件会保留。'))return
  if(['pause','accept','cancel'].includes(op))await api(op)
  if(op==='revise')return modal('要求返工',label('修改要求','text'),'提交',d=>api(op,d))
  if(op==='save'||op==='commit')return modal(op==='save'?'命名恢复点':'提交工作区改动',label('说明','title')+(op==='commit'?'<p>将提交快照包含的全部文件并重置暂存区，请先确认改动。</p>':''),'确认',d=>api(op,d))
  if(op==='fork')return modal('创建独立实现',label('分支工作区名称','name',p.name+' · 新方案'),'创建并打开',async d=>{project=await api(op,{id,...d});view='对话中心';draft='';conn=''})
  if(op==='diff'){
    const data=await api(op,{id})
    const branches=await api('branches')
    modal('版本差异','<label>比较基准<select id="base"><option value="">快照时的 HEAD</option>'+options(state.cps.map(c=>({id:c.id,name:c.title+' · '+when(c.at)})))+options(branches.map(c=>({id:c.checkpoint,name:'分支最新快照 · '+c.name})))+'</select></label><pre id="changes">'+h(data||'无差异')+'</pre>')
    $('#base').onchange=async e=>{
      const base=e.target.value
      $('#changes').textContent=await api(op,{id,base,branch:branches.find(b=>b.checkpoint===base)?.id})||'无差异'
    }
    return
  }
  if(op==='files'){
    const data=await api(op)
    return modal('工作区文件','<pre>'+h(data.status||'没有未提交的变更')+'</pre>'+data.names.map(f=>'<div>'+btn('read',h(f),f,'subtle')+'</div>').join(''))
  }
  if(op==='read')return modal(id,'<pre>'+h(await api(op,{name:id}))+'</pre>')
  if(op==='memory'){await api(op,{text:$('#memory').value});toast('已保存')}
  if(op==='search'){
    modal('搜索项目历史','<input id="query" placeholder="输入关键词"><div id="results"></div>')
    $('#query').oninput=async e=>$('#results').innerHTML=e.target.value.trim()?(await api('search',{text:e.target.value})).map(item).join(''):''
    return
  }
  if(op==='check')return toast(await api(op,{connection:id}))
  if(op==='team')return modal('自动团队分工','<p>新任务的规划者在会话中选择。</p><label>开发<select name="developer">'+options(p.agents,p.team?.developer||p.agents[1].id)+'</select></label><label>审查<select name="reviewer">'+options(p.agents,p.team?.reviewer||p.agents[2].id)+'</select></label>','保存',d=>api(op,d))
  if(op==='agent'){
    const a=who(id)
    return modal('团队成员',label('名称','name',a.name)+label('职责','role',a.role)+'<label>默认接入<select name="connection">'+options(allowed(),a.connection)+'</select></label><label>工作规范<textarea name="instructions">'+h(a.instructions)+'</textarea></label><label><input type="checkbox" name="write" '+(a.write?'checked':'')+'> 开发阶段允许写入</label>','保存',d=>api(op,{id,...d}))
  }
  if(op==='connect')return modal('添加按量 API','<label>厂商<select name="vendor">'+state.vendors.map(v=>'<option>'+v+'</option>').join('')+'</select></label>'+label('连接名称','name')+label('模型 ID','model')+'<label>API Key<input name="key" type="password" autocomplete="off"></label><small>使用 Windows DPAPI 加密。留空时读取厂商大写名加 _API_KEY 环境变量。请勿输入网页会员凭据或受限套餐密钥。</small>','添加',d=>api(op,d))
  if(op==='allow')return modal('项目白名单',state.connections.map(c=>'<label><input type="checkbox" name="allowed" value="'+c.id+'" '+(p.allowed.includes(c.id)?'checked':'')+'> '+h(c.name)+'</label>').join(''),'保存',(_,fd)=>api(op,{allowed:fd.getAll('allowed')}))
  await refresh()
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-act]')
  if(b)act(b.dataset.act,b.dataset.id).catch(fail)
})
$('dialog').onclose=()=>{$('#modal').oninput=null;$('#modal').innerHTML=''}
document.addEventListener('input',e=>{if(e.target.id==='draft')draft=e.target.value})
document.addEventListener('change',e=>{
  const {id,value}=e.target
  if(id==='project'){project=value;draft='';agent='';conn='';$('aside').classList.remove('open')}
  else if(id==='mode')mode=value
  else if(id==='agent')agent=value
  else if(id==='conn')conn=value
  else return
  refresh().catch(fail)
})
const stream=new EventSource('/events')
stream.onmessage=e=>{
  $('#online').textContent='本地服务在线'
  if(e.data!==project&&e.data!=='ready'||timer)return
  timer=setTimeout(()=>{timer=null;if(view!=='项目记忆'||e.data==='ready')refresh().catch(fail)},160)
}
stream.onerror=()=>$('#online').textContent='连接中断'
refresh().catch(fail)
