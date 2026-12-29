export const escapeHtml = value => String(value ?? "—").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

// 先整体转义。仅识别显式 HTTP(S) 链接，不解析 HTML、图片或代码语言属性。
export function renderMarkdown(text) {
  const lines = escapeHtml(text).replace(/\r\n?/g,"\n").split("\n");
  const inline = s => s.replace(/`([^`]+)`|\*\*([^*]+)\*\*|(?<!!)\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)/gi, (raw,code,bold,label,href) => {
    if (code) return "<code>"+code+"</code>";
    if (bold) return "<strong>"+bold+"</strong>";
    try {
      const url = new URL(href.replaceAll("&amp;","&"));
      if (!["http:","https:"].includes(url.protocol) || url.username || url.password) return raw;
      return '<a href="'+href+'" target="_blank" rel="noopener noreferrer">'+label+'</a>';
    } catch { return raw; }
  });
  const cells = s => s?.startsWith("|") && s.endsWith("|") && s.length>2
    ? s.slice(1,-1).split("|").map(c=>c.trim()) : null;
  const row = (values,tag) => "<tr>"+values.map(c=>"<"+tag+">"+inline(c)+"</"+tag+">").join("")+"</tr>";
  const blocks = [], paragraph = [];
  function flush() {
    if (paragraph.length) blocks.push("<p>"+paragraph.splice(0).join("<br>")+"</p>");
  }
  const list = /^([-+*]|\d+\.)\s+(.+)$/;
  for (let i=0; i<lines.length;) {
    const line = lines[i++].trim();
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    const item = list.exec(line);
    const head = cells(line), rule = head && cells(lines[i]?.trim());
    if (!line) flush();
    else if (line.startsWith("```")) {
      flush();
      const start = i;
      while (i<lines.length && lines[i].trim()!=="```") i++;
      blocks.push("<pre><code>"+lines.slice(start,i++).join("\n")+"</code></pre>");
    } else if (heading) {
      flush();
      const tag = "h"+heading[1].length;
      blocks.push("<"+tag+">"+inline(heading[2])+"</"+tag+">");
    } else if (rule && rule.length===head.length && rule.every(c=>/^:?-+:?$/.test(c))) {
      flush();
      i++;
      const rows = [];
      let values;
      while ((values=cells(lines[i]?.trim())) && values.length===head.length) {
        rows.push(row(values,"td"));
        i++;
      }
      blocks.push('<div class="table-wrap"><table><thead>'+row(head,"th")+"</thead><tbody>"+rows.join("")+"</tbody></table></div>");
    } else if (item) {
      flush();
      const ordered = item[1].endsWith("."), tag = ordered ? "ol" : "ul";
      const items = [item[2]];
      let next;
      while (i<lines.length && (next=list.exec(lines[i].trim())) && next[1].endsWith(".")===ordered) {
        items.push(next[2]);
        i++;
      }
      blocks.push("<"+tag+">"+items.map(s=>"<li>"+inline(s)+"</li>").join("")+"</"+tag+">");
    } else paragraph.push(inline(line));
  }
  flush();
  return blocks.join("");
}
