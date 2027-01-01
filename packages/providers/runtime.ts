import {spawn,execFileSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {existsSync} from 'node:fs'
import {join} from 'node:path'

export const endpoints={
  deepseek:'https://api.deepseek.com',glm:'https://open.bigmodel.cn/api/paas/v4',
  openai:'https://api.openai.com/v1',grok:'https://api.x.ai/v1',
  kimi:'https://api.moonshot.cn/v1',qwen:'https://dashscope.aliyuncs.com/compatible-mode/v1',
  gemini:'https://generativelanguage.googleapis.com/v1beta/openai',
  claude:'https://api.anthropic.com/v1'
}
export function credential(input:string,encrypt:boolean){
  if(process.platform!=='win32')throw Error('本机密钥保存需要 Windows DPAPI，请改用环境变量')
  const script='Add-Type -AssemblyName System.Security; $x=[Console]::In.ReadToEnd(); $utf=[Text.Encoding]::UTF8; $dp=[Security.Cryptography.ProtectedData]; '+
    (encrypt?'[Convert]::ToBase64String($dp::Protect($utf.GetBytes($x),$null,"CurrentUser"))':'$utf.GetString($dp::Unprotect([Convert]::FromBase64String($x),$null,"CurrentUser"))')
  try{return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input,encoding:'utf8',windowsHide:true,timeout:10000}).trim()}
  catch{throw Error('Windows 凭证加解密失败，请使用环境变量')}
}
export function key(c:any){
  return c.secret?credential(c.secret,false):process.env[c.vendor.toUpperCase()+'_API_KEY']
}
export function codexCommand(){
  if(process.platform!=='win32')return ['codex']
  const root=join(process.env.APPDATA||'','npm','node_modules','@openai','codex')
  const exe=join(root,'node_modules','@openai','codex-win32-x64','vendor','x86_64-pc-windows-msvc','bin','codex.exe')
  return existsSync(exe)?[exe]:existsSync(join(root,'bin','codex.js'))?[process.execPath,join(root,'bin','codex.js')]:['codex.exe']
}
export function login(){
  const [cmd,...args]=codexCommand()
  try{
    execFileSync(cmd,[...args,'login','status'],{windowsHide:true,stdio:'ignore',timeout:5000})
    return 'Codex CLI 已登录，额度未知'
  }catch{return ''}
}
export async function check(c:any){
  if(c.vendor==='codex')return login()||'未登录或未找到 Codex CLI'
  if(c.vendor==='demo')return '本地演示可用'
  const k=key(c)
  if(!k)throw Error('未配置凭证')
  const balance=c.vendor==='deepseek'
  const r=await fetch(endpoints[c.vendor]+(balance?'/user/balance':'/models'),{headers:{Authorization:'Bearer '+k},signal:AbortSignal.timeout(12000),redirect:'error'})
  if(!r.ok)throw Error('检测失败 HTTP '+r.status)
  const data:any=await r.json()
  return balance?data.balance_infos.map((i:any)=>i.currency+' '+i.total_balance).join(' / '):'接口可达，可用额度未知，模型权限以实际调用为准'
}

export interface Run {
  dir:string; connection:any; prompt:string; thread?:string; write:boolean; signal:AbortSignal
  emit:(text:string)=>void; event:(type:string,text:string)=>void; session:(id:string)=>void
}
export interface ProviderAdapter { execute:(run:Run)=>Promise<void> }
async function api(r:Run){
  const c=r.connection,k=key(c)
  if(!k)throw Error('未配置 API Key')
  const response=await fetch(endpoints[c.vendor]+'/chat/completions',{
    method:'POST',redirect:'error',signal:r.signal,headers:{Authorization:'Bearer '+k,'Content-Type':'application/json'},
    body:JSON.stringify({model:c.model,stream:true,max_tokens:4096,messages:[{role:'user',content:r.prompt}]})
  })
  if(!response.ok)throw Error('HTTP '+response.status+' '+({401:'凭证无效',402:'余额不足',429:'达到限流或额度上限'}[response.status]||'调用失败'))
  let done=false
  for await(const line of createInterface({input:(await import('node:stream')).Readable.fromWeb(response.body as any)})){
    if(!line.startsWith('data:'))continue
    const s=line.slice(5).trim()
    if(s==='[DONE]'){done=true;break}
    const obj=JSON.parse(s)
    if(obj.error)throw Error('服务端返回错误')
    if(obj.usage)r.event('usage',JSON.stringify(obj.usage))
    const choice=obj.choices?.[0]
    if(choice?.delta?.content)r.emit(choice.delta.content)
    if(choice?.finish_reason && choice.finish_reason!=='stop')throw Error('输出未完成 '+choice.finish_reason)
  }
  if(!done)throw Error('流式响应中断')
}

async function codex(r:Run){
  const [cmd,...args]=codexCommand()
  const env={...process.env}
  for(const name of Object.keys(env))if(/(API_KEY|TOKEN|SECRET|PASSWORD)/i.test(name))delete env[name]
  const child=spawn(cmd,[...args,'app-server'],{cwd:r.dir,windowsHide:true,env})
  child.stderr.resume()
  child.stdin.on('error',()=>{})
  let seq=0,thread=r.thread,turnId='',last='',finished=false
  const pending=new Map<number,any>()
  const send=(data:any)=>child.stdin.write(JSON.stringify(data)+'\n')
  const call=(method:string,params:any)=>new Promise<any>((resolve,reject)=>{
    pending.set(++seq,{resolve,reject})
    send({method,params,id:seq})
  })
  let resolveTurn:any,rejectTurn:any
  const turn=new Promise<void>((yes,no)=>{resolveTurn=yes;rejectTurn=no})
  turn.catch(()=>{})
  const fail=(err:Error)=>{
    for(const p of pending.values())p.reject(err)
    rejectTurn(err)
  }
  child.once('error',fail)
  child.once('exit',()=>fail(Error('Codex 进程已退出')))
  const abort=()=>{
    if(turnId)send({id:++seq,method:'turn/interrupt',params:{threadId:thread,turnId}})
    fail(Error('执行已中断'))
  }
  r.signal.addEventListener('abort',abort,{once:true})
  createInterface({input:child.stdout}).on('line',line=>{
    if(finished)return
    try{
      const m=JSON.parse(line),p=m.params||{}
      if(!m.method){
        const req=pending.get(m.id)
        pending.delete(m.id)
        if(m.error)req?.reject(Error(m.error.message))
        else req?.resolve(m.result)
      }else if(m.id!==undefined){
        r.event('tool','已拒绝额外权限请求 '+m.method)
        send({id:m.id,...(m.method.endsWith('/requestApproval')?{result:{decision:'decline'}}:{error:{code:-32601,message:'Unsupported'}})})
      }else if(p.threadId===thread){
        if(m.method==='item/agentMessage/delta'){last+=p.delta;r.emit(p.delta)}
        if(m.method==='item/completed'){
          const item=p.item
          if(item.type==='agentMessage'&&item.text&&!last.endsWith(item.text))r.emit(item.text)
          if(item.type==='commandExecution')r.event('tool',JSON.stringify([item.command,item.exitCode,item.aggregatedOutput?.slice(-6000)]))
          if(item.type==='fileChange')r.event('tool',JSON.stringify(item.changes.map((i:any)=>i.path)))
        }
        if(m.method==='turn/completed'&&(!turnId||turnId===p.turn.id)){
          p.turn.status==='completed'?resolveTurn():rejectTurn(Error(p.turn.error?.message||p.turn.status))
        }
      }
    }catch(e){fail(e as Error)}
  })
  try{
    await call('initialize',{clientInfo:{name:'transform_station',version:'0.1.0'}})
    send({method:'initialized'})
    const opts={cwd:r.dir,approvalPolicy:'never',sandbox:r.write?'workspace-write':'read-only'}
    const result=thread?await call('thread/resume',{...opts,threadId:thread}):await call('thread/start',opts)
    thread=result.thread.id
    r.session(thread!)
    if(result.thread.turns?.some((t:any)=>t.status==='inProgress'))throw Error('存在未结束的原生轮次，需核对后再继续')
    const start=await call('turn/start',{threadId:thread,input:[{type:'text',text:r.prompt}]})
    turnId=start.turn.id
    await turn
  }finally{
    finished=true
    r.signal.removeEventListener('abort',abort)
    child.stdin.end()
    if(child.exitCode===null)await new Promise<void>(resolve=>{
      const timer=setTimeout(()=>child.kill(),1500)
      child.once('close',()=>{clearTimeout(timer);resolve()})
    })
  }
}

async function demo(r:Run){
  const msg=r.prompt.includes('生成执行方案')?'1. 明确需求和验收条件。\n2. 在独立工作目录生成示例交付物。\n3. 核对文件和验收结果。':r.write?'已准备演示文件，确认写入后可比较版本。\n<file path="demo.md"># TransformStation\n\n本地演示任务已执行。\n</file>':'已收到任务。本地演示仅验证协作流程，不会调用模型或执行测试。'
  for(const part of msg.match(/[\s\S]{1,8}/g)!){
    await new Promise(resolve=>setTimeout(resolve,60))
    r.signal.throwIfAborted()
    r.emit(part)
  }
}
export const adapters:Record<string,ProviderAdapter>={codex:{execute:codex},demo:{execute:demo},api:{execute:api}}
