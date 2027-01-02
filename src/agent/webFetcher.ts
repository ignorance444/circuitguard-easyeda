import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import http from "node:http";
import https from "node:https";

export interface ReferencePage {
  url:string; ok:boolean; title:string; text:string; links:string[]; error?:string;
  truncated?:boolean;
}

export function extractUrls(text:string) {
  const urls=new Set<string>();
  for (const [url] of text.matchAll(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi)) {
    let end=url.length;
    const balance=(open:string,close:string)=>url.split(close).length-url.split(open).length;
    let round=balance("(",")"), square=balance("[","]");
    while (end && (/[.,;!?]/.test(url[end-1]!) || url[end-1]===")" && round-- > 0 ||
      url[end-1]==="]" && square-- > 0)) end--;
    urls.add(url.slice(0,end));
    if (urls.size===3) break;
  }
  return [...urls];
}

// 只使用公网单播地址。IPv6 仅开放 2000::/3，另排除特殊用途及过渡网段。
const special=new BlockList();
for (const cidr of [
  "0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8","169.254.0.0/16",
  "172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.31.196.0/24","192.52.193.0/24",
  "192.88.99.0/24","192.168.0.0/16","192.175.48.0/24","198.18.0.0/15","198.51.100.0/24",
  "203.0.113.0/24","224.0.0.0/3","2001::/23","2001:db8::/32","2002::/16","3fff::/20","2620:4f:8000::/48",
]) {
  const [ip,bits]=cidr.split("/");
  special.addSubnet(ip!,Number(bits),isIP(ip!)===4?"ipv4":"ipv6");
}
function forbidden(ip:string) {
  return isIP(ip)===4 ? special.check(ip) :
    isIP(ip)!==6 || !/^[23][a-f\d]{3}:/i.test(ip) || special.check(ip,"ipv6");
}
function validate(url:URL) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    throw Error("仅允许无账号密码的 HTTP(S) 链接");
  const host=url.hostname.replace(/^\[|\]$/g,"").replace(/\.$/,"");
  if (!host || /(^|\.)localhost$/i.test(host) || (isIP(host) && forbidden(host)))
    throw Error("拒绝本地、私网或保留地址");
  return host;
}

function decode(s:string) {
  const named:Record<string,string>={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" "};
  return s.replace(/&(amp|lt|gt|quot|apos|nbsp|#x[\da-fA-F]+|#\d+);/g,(match,key:string)=>{
    if (key[0]!=="#") return named[key]!;
    const n=Number(key.slice(1).replace(/^x/,"0x"));
    return n<=0x10ffff ? String.fromCodePoint(n) : match;
  });
}
const plain=(s:string)=>decode(s.replace(/<[^<>]*>/g," ")).replace(/\s+/g," ").trim();

export function parseHtml(html:string, base:string) {
  const url=new URL(base);
  const clean=html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|svg|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi," ");
  const title=plain(clean.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const body=clean.match(/<body\b[^>]*>([\s\S]*)/i)?.[1] ?? clean;
  const links=new Set<string>();
  const boards=new Set<string>();
  for (const [,attrs,label] of body.matchAll(/<a\b([^<>]*)>((?:(?!<a\b)[\s\S])*?)<\/a\s*>/gi)) {
    const m=attrs!.match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i);
    if (!m) continue;
    try {
      const target=new URL(decode(m[1] ?? m[2] ?? m[3]!),url);
      target.hash="";
      if (target.origin!==url.origin || target.href===url.href || target.href.length>2048) continue;
      validate(target);
      if (/核心板|学习板|底板/.test(plain(label!)) && new URL(".",target).href===new URL(".",url).href)
        boards.add(target.href);
      else if (/硬件|原理图|引脚|规格|pinout|schematic|hardware/i.test(plain(label!)+" "+decodeURI(target.pathname)))
        links.add(target.href);
      if (boards.size+links.size>=32) break;
    } catch { /* 跳过无效子链接 */ }
  }
  // 文档站常有很长的导航栏，优先保留主文章及其各级标题。
  const article=body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? body;
  const text=decode(article.replace(/<\/?(?:h[123]|p|li|tr|div|br|section|article)\b[^>]*>/gi,"\n")
    .replace(/<[^<>]*>/g," ")).replace(/[^\S\n]+/g," ").replace(/ ?\n[ \n]*/g,"\n").trim();
  return {title:title.slice(0,300),text:text.slice(0,12000),links:[...new Set([...boards,...links])].slice(0,12),truncated:text.length>12000};
}

async function request(url:URL,signal:AbortSignal) {
  const host=validate(url);
  signal.throwIfAborted();
  const addresses=await lookup(host,{all:true});
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(a=>forbidden(a.address))) throw Error("DNS 返回非公网地址");
  // 连接已校验的 IP，保留原始 Host、证书校验与 SNI，禁止二次解析和连接池复用。
  const tls=url.protocol==="https:";
  return new Promise<http.IncomingMessage>((resolve,reject)=>{
    (tls?https:http).get({
      hostname:addresses[0]!.address,port:url.port || (tls?443:80),path:url.pathname+url.search,
      servername:isIP(host) ? "" : host,agent:false,signal,
      headers:{Host:url.host,"User-Agent":"CircuitGuard/1.0","Accept-Encoding":"identity"},
    },resolve).once("error",reject);
  });
}

async function read(url:URL,signal:AbortSignal,origin?:string):Promise<ReferencePage> {
  for (let hop=0;;hop++) {
    if (origin && url.origin!==origin) throw Error("子链接跳转到其他来源");
    const response=await request(url,signal);
    try {
      const status=response.statusCode ?? 0;
      const location=response.headers.location;
      if ([301,302,303,307,308].includes(status) && location) {
        if (hop>=3) throw Error("重定向超过 3 次");
        url=new URL(location,url);
        continue;
      }
      if (status<200 || status>=300) throw Error("HTTP "+status);
      const mime=response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (!mime || !["text/html","text/plain","text/markdown","application/json"].includes(mime))
        throw Error("不支持该响应类型");
      if (response.headers["content-encoding"] && response.headers["content-encoding"]!=="identity")
        throw Error("不支持压缩响应");
      const chunks:Buffer[]=[];
      let left=2*1024*1024;
      for await (const chunk of response) {
        chunks.push(chunk.subarray(0,left));
        left-=chunk.length;
        if (left<=0) break;
      }
      const raw=Buffer.concat(chunks).toString("utf8");
      const result=mime==="text/html" ? parseHtml(raw,url.href) :
        {text:raw.trim().slice(0,12000),title:"",links:[],truncated:raw.length>12000};
      if (!result.text) throw Error("页面无可读正文");
      return {url:url.href,ok:true,...result,truncated:left<=0 || result.truncated};
    } finally { response.destroy(); }
  }
}

async function page(raw:string,parent?:AbortSignal,origin?:string):Promise<ReferencePage> {
  const timeout=AbortSignal.timeout(15000);
  const signal=parent ? AbortSignal.any([parent,timeout]) : timeout;
  let url="";
  try {
    const target=new URL(raw);
    if (!target.username && !target.password && /^https?:$/.test(target.protocol)) url=target.href;
    // DNS lookup 本身不支持 AbortSignal，超时后也不得发起请求。
    return await Promise.race([read(target,signal,origin),new Promise<never>((_,reject)=>
      signal.addEventListener("abort",()=>reject(signal.reason),{once:true}))]);
  } catch (e) {
    parent?.throwIfAborted();
    const error=timeout.aborted ? "读取超时（15 s）" : e instanceof TypeError ? "链接格式无效" :
      (e as NodeJS.ErrnoException).code || (e as Error).message;
    return {url,ok:false,title:"",text:"",links:[],error};
  }
}

export async function fetchReferencePages(urls:string[],signal?:AbortSignal,followLinks=true) {
  signal?.throwIfAborted();
  const roots=[...new Set(urls)].slice(0,3);
  const pages=await Promise.all(roots.map(url=>page(url,signal)));
  if (!followLinks) return pages;
  const seen=new Set([...roots,...pages.map(p=>p.url)]);
  const links=[...new Set(pages.flatMap(p=>p.links))].filter(u=>!seen.has(u)).slice(0,2);
  return pages.concat(await Promise.all(links.map(u=>page(u,signal,new URL(u).origin))));
}
