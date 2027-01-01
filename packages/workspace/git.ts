import {execFileSync} from 'node:child_process'
import {mkdirSync,existsSync,realpathSync,statSync,readFileSync,writeFileSync,rmSync,openSync,closeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve,relative,isAbsolute,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'

function git(dir:string,args:string[],env={}) {
  const log=join(tmpdir(),'station-'+randomUUID())
  const fd=openSync(log,'wx',0o600)
  try{
    execFileSync('git',['-c','core.hooksPath='+log,'-c','user.name=TransformStation','-c','user.email=local@station.invalid',...args],{
      cwd:dir,env:{...process.env,GIT_TERMINAL_PROMPT:'0',...env},windowsHide:true,timeout:30000,stdio:['ignore',fd,'ignore']
    })
    return readFileSync(log,'utf8').trimEnd()
  }finally{closeSync(fd);rmSync(log,{force:true})}
}
export function init(dir:string, source=''){
  mkdirSync(dir,{recursive:true})
  if(source){
    const src=realpathSync(source)
    git(src,['rev-parse','--verify','HEAD'])
    git(dir,['clone','--no-local','--no-tags','--single-branch','--',src,'.'])
    git(dir,['remote','remove','origin'])
  }else{
    git(dir,['init','-b','main'])
    git(dir,['commit','--allow-empty','-m','Initialize workspace'])
  }
  return head(dir)
}
export const head=(dir:string)=>git(dir,['rev-parse','HEAD'])
export const status=(dir:string)=>git(dir,['status','--short','--untracked-files=all'])
export function snapshot(dir:string,id:string){
  const base=head(dir)
  const index=join(git(dir,['rev-parse','--absolute-git-dir']),'station-'+randomUUID())
  const env={GIT_INDEX_FILE:index}
  try{
    git(dir,['read-tree',base],env)
    git(dir,['add','-A','--','.',...['.env*','*.pem','*.key','*.pfx','node_modules/**','.station/**'].map(s=>':(exclude,glob,icase)**/'+s)],env)
    const tree=git(dir,['write-tree'],env)
    const hash=tree===git(dir,['rev-parse','HEAD^{tree}'])?base:git(dir,['commit-tree',tree,'-p',base,'-m','Checkpoint '+id])
    git(dir,['update-ref','refs/station/'+id,hash])
    return {base,hash}
  }finally{rmSync(index,{force:true})}
}
export function fork(dir:string,target:string,id:string,hash:string){
  git(dir,['worktree','add','-b','attempt/'+id,target,hash])
}
export function diff(dir:string,base:string,hash:string){
  return git(dir,['diff','--no-ext-diff','--no-textconv',base,hash,'--']).slice(0,60000)
}
export function commit(dir:string,hash:string,message:string){
  if(git(dir,['rev-parse',hash+'^{tree}'])!==git(dir,['rev-parse','HEAD^{tree}'])){
    const next=git(dir,['commit-tree',git(dir,['rev-parse',hash+'^{tree}']),'-p',head(dir),'-m',message])
    git(dir,['reset','--mixed',next])
  }
  return head(dir)
}
export function safeFile(dir:string,name:string){
  if(!name || name.includes('\\') || /[:\x00-\x1f]/.test(name) || name.split('/').some(s=>!s||s.startsWith('.')||/[. ]$/.test(s)||/^(node_modules|con|nul|aux|prn|com\d|lpt\d)(\.|$)/i.test(s))||/\.(pem|key|pfx|exe|dll)$/i.test(name)) throw Error('文件路径受限')
  const path=resolve(dir,name)
  let probe=path
  while(!existsSync(probe)&&dirname(probe)!==probe)probe=dirname(probe)
  const rel=relative(realpathSync(dir),realpathSync(probe))
  if(rel.startsWith('..')||isAbsolute(rel)||realpathSync(probe)!==probe)throw Error('路径超出工作区或含链接')
  return path
}
export function read(dir:string,name:string){
  const path=safeFile(dir,name)
  if(!existsSync(path))return ''
  const stat=statSync(path)
  if(!stat.isFile()||stat.size>64000||stat.nlink>1)throw Error('只支持 64KB 以内的普通文本文件')
  const data=readFileSync(path,'utf8')
  if(data.includes('\0')||data.includes('\uFFFD'))throw Error('仅支持 UTF-8 文本')
  return data
}
export function write(dir:string,name:string,content:string){
  const path=safeFile(dir,name)
  read(dir,name)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,content,{flag:existsSync(path)?'w':'wx'})
}
export function files(dir:string){
  return git(dir,['-c','core.quotePath=false','ls-files','-co','--exclude-standard']).split('\n').filter(s=>s&&!/(^|\/)\.|\.(key|pfx|pem)$/i.test(s)).slice(0,300)
}
