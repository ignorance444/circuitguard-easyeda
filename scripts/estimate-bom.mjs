import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {inspectProject} from "../dist/semantic/inspectBoard.js";
import {projectPath} from "../dist/parser/projectImporter.js";
import {bomRows,estimateBom} from "../dist/toolkit/bom.js";

const [project,prices,before]=process.argv.slice(2);
if(!project) throw Error("用法 npm run bom -- <工程目录> [报价.json] [基准工程目录]");
const quote=prices ? JSON.parse(await readFile(prices,"utf8")) : {};
async function estimate(dir) {
  const board=await inspectProject(await projectPath(resolve(dir)));
  if(board.pcbCount!==1) throw Error("单板估价需单 PCB 工程。");
  return estimateBom(bomRows(board),quote);
}
const current=await estimate(project);
const baseline=before ? await estimate(before) : undefined;
const change=baseline?.total!=null && current.total!==null ? Number((current.total-baseline.total).toFixed(4)) : null;
console.log(JSON.stringify({...current,baselineTotal:baseline?.total??null,change},null,2));
