const utf8 = new TextDecoder();

export async function zipEntries(file, include, { kind, duplicate }) {
  const tail = new Uint8Array(await file.slice(-65557).arrayBuffer());
  const view = new DataView(tail.buffer);
  let end = tail.length - 22;
  while (end >= 0 && !(view.getUint32(end,true) === 0x06054b50 && end + 22 + view.getUint16(end+20,true) === tail.length)) end--;
  if (end < 0) throw Error("文件不完整，或不是 ZIP 格式的 " + kind + "。");
  const size = view.getUint32(end+12,true), offset = view.getUint32(end+16,true);
  if (size > 32*1024*1024 || offset+size > file.size) throw Error("无法读取 ZIP 目录（暂不支持 ZIP64）。");
  const bytes = new Uint8Array(await file.slice(offset,offset+size).arrayBuffer());
  const dir = new DataView(bytes.buffer), selected = new Map();
  for (let at=0; at<bytes.length;) {
    if (at+46>size || dir.getUint32(at,true)!==0x02014b50) throw Error("ZIP 文件目录损坏。");
    const u16 = n => dir.getUint16(at+n,true), u32 = n => dir.getUint32(at+n,true);
    const next = at + 46 + u16(28) + u16(30) + u16(32);
    if (next > size) throw Error("ZIP 文件目录损坏。");
    const name = utf8.decode(bytes.subarray(at+46,at+46+u16(28)));
    if (include(name)) {
      if (selected.has(name)) throw Error(duplicate);
      selected.set(name,{offset:u32(42),packed:u32(20),size:u32(24),method:u16(10)});
    }
    at = next;
  }
  return selected;
}
export async function openEntry(file, entry) {
  if (entry.offset+30>file.size) throw Error("包内文件头不完整。");
  const header = new DataView(await file.slice(entry.offset,entry.offset+30).arrayBuffer());
  if (header.getUint32(0,true)!==0x04034b50) throw Error("包内文件头无效。");
  const start = entry.offset+30+header.getUint16(26,true)+header.getUint16(28,true);
  if (start+entry.packed>file.size) throw Error("包内文件不完整。");
  let stream = file.slice(start,start+entry.packed).stream();
  if (entry.method===8) stream=stream.pipeThrough(new DecompressionStream("deflate-raw"));
  else if (entry.method!==0) throw Error("当前浏览器不支持此包的压缩方式。");
  return stream;
}
export async function extractEntry(file, entry, limit, tooLarge) {
  if (entry.size>limit || entry.packed>limit) throw Error(tooLarge);
  const stream=await openEntry(file,entry);
  const reader=stream.getReader(), output=new Uint8Array(entry.size);
  let pos=0;
  for (;;) {
    const {value,done}=await reader.read();
    if (done) break;
    if (pos+value.length>output.length) { await reader.cancel(); throw Error("包内文件长度异常。"); }
    output.set(value,pos); pos+=value.length;
  }
  if (pos!==output.length) throw Error("包内文件不完整。");
  return output;
}
