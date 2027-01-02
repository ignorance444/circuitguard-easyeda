import {cp,mkdir,readFile,writeFile} from "node:fs/promises";
import {join,resolve,relative,sep,isAbsolute} from "node:path";
import {projectPath} from "../dist/parser/projectImporter.js";
import {createProjectCopy} from "../dist/cli/projectCopy.js";
import {runFormatAudit} from "../dist/cli/drcRunner.js";
import {restoreNcStyle} from "../dist/toolkit/intentionalPins.js";

const [input,target]=process.argv.slice(2);
if(!input || !target) throw Error("用法 npm run repair:nc -- <原工程文件夹> <不存在的新目录>");
const source=await projectPath(resolve(input)),dest=resolve(target),rel=relative(source,dest);
if(!rel || !(isAbsolute(rel) || rel.startsWith(".."+sep) || rel==="..")) throw Error("输出目录不能在原工程内。");
const copy=await createProjectCopy(source);
try {
  const before=await runFormatAudit(copy.dir);
  let count=0;
  for(const f of before.files) {
    if(f.ok || !/\.esch2$/i.test(f.file)) continue;
    const path=join(copy.dir,f.file);
    const result=restoreNcStyle(await readFile(path,"utf8"));
    if(result.count) await writeFile(path,result.output);
    count+=result.count;
  }
  if(!count) throw Error("未发现需要恢复显示字段的空接标记，未写入新工程。");
  const after=await runFormatAudit(copy.dir);
  if(!after.ok) throw Error("复验仍有未通过项，未写入新工程。");
  await mkdir(dest);
  await cp(copy.dir,dest,{recursive:true,force:false,errorOnExist:true});
  console.log(JSON.stringify({count,format:after.ok,files:after.files.map(f=>[f.file,f.summary])},null,2));
} finally {await copy.cleanup();}
