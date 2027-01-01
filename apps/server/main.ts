import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {Station} from '../../packages/core/station.ts'
const port=Number(process.env.STATION_PORT||4173)
const host='127.0.0.1:'+port
const url='http://'+host
const token=randomBytes(24).toString('hex')
const clients=new Set<any>()
const station=new Station(resolve(process.env.STATION_HOME||'.station'),id=>{
  for(const c of clients)c.write('data: '+id+'\n\n')
})
const assets={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']}
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
  res.setHeader('X-Content-Type-Options','nosniff')
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==url||req.headers['sec-fetch-site']==='cross-site'){res.writeHead(403).end();return}
  if(req.method==='GET'&&Object.hasOwn(assets,req.url!)){
    const [file,type]=assets[req.url!]
    res.setHeader('Content-Type',type+'; charset=utf-8')
    res.end(readFileSync(new URL('../web/'+file,import.meta.url),'utf8').replace('__TOKEN__',token))
  }else if(req.url==='/events'&&req.method==='GET'){
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.write('data: ready\n\n')
    clients.add(res);res.on('close',()=>clients.delete(res))
  }else if(req.url==='/api'&&req.method==='POST'&&req.headers['x-station']===token){
    res.setHeader('Content-Type','application/json')
    try{
      const chunks=[];let n=0
      for await(const chunk of req){
        if((n+=chunk.length)>2000000)throw Error('请求过大')
        chunks.push(chunk)
      }
      const d=JSON.parse(Buffer.concat(chunks).toString())
      const data=d.op==='state'?station.state(d.project):await station.action(d)
      res.end(JSON.stringify({data}))
    }catch(e:any){res.writeHead(400);res.end(JSON.stringify({error:e.message}))}
  }else res.writeHead(404).end()
})
server.listen(port,'127.0.0.1',()=>console.log('TransformStation '+url))
