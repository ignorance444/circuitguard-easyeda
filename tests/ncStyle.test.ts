import {it,expect} from "vitest";
import {restoreNcStyle} from "../src/toolkit/intentionalPins.ts";

it("客户端保存后只恢复已有空接标记的样式，保留有效字段、换行和端点，重复修复幂等",()=>{
  const nc='{"type":"ATTR","ticket":73,"id":"xyz"}||{"key":"NO_CONNECT","value":"yes","parentId":"abc-e9","x":245,"y":15.0,"color":"#000"}|';
  const other=nc.replace("NO_CONNECT","NET");
  const sample=other+"\r\n"+nc+"\r\n";
  const result=restoreNcStyle(sample);
  expect(result.count).toBe(1);
  expect(result.output.startsWith(other+"\r\n"+nc.slice(0,-2))).toBe(true);
  expect(result.output).toContain('"fillColor":null}|\r\n');
  expect(restoreNcStyle(result.output)).toEqual({count:0,output:result.output});
  expect(restoreNcStyle(nc.replace("yes","no")).count).toBe(0);
});
