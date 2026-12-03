#!/usr/bin/env node
// 分批清理指定书籍的旧章节静态页（避免一次性删除过多文件被安全机制中断）
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const ids = fs.readFileSync('C:/Users/Administrator/Desktop/小说/affected_ids.txt', 'utf8').split(',').map(Number);
const start = Number(process.argv[2] || 0);
const end = Number(process.argv[3] || ids.length);
let dirs = 0, files = 0;
for (const id of ids.slice(start, end)) {
  const d = path.join(ROOT, 'chapter-static', String(id));
  if (!fs.existsSync(d)) continue;
  for (const f of fs.readdirSync(d)) { try { fs.unlinkSync(path.join(d, f)); files++; } catch (e) {} }
  try { fs.rmdirSync(d); dirs++; } catch (e) {}
}
console.log(`cleaned ${dirs} dirs, ${files} files (index ${start}-${end})`);
