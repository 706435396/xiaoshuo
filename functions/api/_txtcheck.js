// 共享：TXT 上传自检（服务端）。与 tools/precheck_txt.py、functions/chapter/_lib.js 解码规则一致。
// 硬禁止：PUA / U+FFFD（不可恢复乱码）、无 BOM UTF-16、无法解码。
// 提醒：常用字密度低、无章节标记。

const CN_FREQ = new Set(
  '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞'
);

const CHAPTER_RE = /^\s*(?:第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章卷回部篇节集]|[Cc]hapter\s+\d+|序章|序言|前言|引言|后记|尾声|楔子|番外|[一二三四五六七八九十百千]+\s*[、﹑.．]|[（(][一二三四五六七八九十百千]+[)）]|\d+\s*[、.．])/;

function ratio(s) {
  const t = String(s).slice(0, 4000);
  if (!t) return 0;
  let n = 0;
  for (const c of t) if (CN_FREQ.has(c)) n++;
  return n / t.length;
}

// 返回 { name, text, fatal } 候选列表。fatal=候选本身是否硬失败
function candidates(buf) {
  const out = [];
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    out.push({ name: 'UTF-8 BOM', text: new TextDecoder('utf-8').decode(buf.subarray(3)) });
    return out;
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    out.push({ name: 'UTF-16LE BOM', text: new TextDecoder('utf-16le').decode(buf.subarray(2)) });
    return out;
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    out.push({ name: 'UTF-16BE BOM', text: new TextDecoder('utf-16be').decode(buf.subarray(2)) });
    return out;
  }
  try {
    out.push({ name: 'UTF-8', text: new TextDecoder('utf-8', { fatal: true }).decode(buf) });
  } catch (_) { /* 非严格 UTF-8 */ }
  try {
    out.push({ name: 'GB18030', text: new TextDecoder('gb18030').decode(buf) });
  } catch (_) { /* 环境不支持则跳过 */ }
  if (buf.length > 100) {
    const sample = buf.subarray(0, 2000);
    let z = 0;
    for (const b of sample) if (b === 0) z++;
    if (z > sample.length * 0.25) {
      out.push({ name: 'UTF-16LE(无BOM,站点不支持)', text: new TextDecoder('utf-16le').decode(buf) });
    }
  }
  return out;
}

// 主检测：返回 { ok, encoding, ratio, chapters, firstChapter, errors[], warns[] }
export function checkText(buf, filename) {
  const errors = [], warns = [];
  if (!/\.txt$/i.test(filename || '')) errors.push('扩展名不是 .txt');
  if (/[\\/:*?"<>|]/.test(filename || '')) errors.push('文件名含 Windows 非法字符');

  const cands = candidates(buf);
  if (!cands.length) {
    errors.push('无法解码：请转存为 UTF-8');
    return { ok: false, errors, warns, encoding: '', ratio: 0, chapters: 0, firstChapter: '' };
  }

  let best = cands[0], bestRatio = -1;
  for (const c of cands) {
    const r = ratio(c.text);
    if (r > bestRatio) { best = c; bestRatio = r; }
  }

  if ((best.name || '').includes('无BOM')) {
    errors.push('无 BOM 的 UTF-16：站点无法识别，请另存为带 BOM 的 UTF-16 或 UTF-8');
  }

  const bad = best.text.match(/[\uE000-\uF8FF\uFFFD]/g);
  if (bad && bad.length) {
    errors.push('含 ' + bad.length + ' 个私用区/替换符字符（U+E000-U+F8FF / U+FFFD）——不可恢复乱码，将被拒收');
  }

  if (bestRatio < 0.08) {
    if (/[\u4e00-\u9fff]/.test(best.text.slice(0, 2000))) {
      warns.push('常用字密度偏低（' + bestRatio.toFixed(3) + '），可能是双重编码或方言/生僻字较多');
    } else {
      warns.push('常用字密度 ' + bestRatio.toFixed(3) + '，正文可能不是中文');
    }
  }

  const lines = best.text.split(/\r?\n/);
  let marks = 0, firstChapter = '';
  for (const line of lines) {
    if (CHAPTER_RE.test(line)) {
      marks++;
      if (!firstChapter) firstChapter = line.trim().slice(0, 60);
    }
  }
  if (!marks) warns.push('未识别到章节标记，阅读页会按 2000 字自动分段（建议每章标题独立成行）');
  if (lines.length < 3) warns.push('正文行数过少');

  return {
    ok: errors.length === 0,
    encoding: best.name,
    ratio: Number(bestRatio.toFixed(3)),
    chapters: marks,
    firstChapter,
    errors,
    warns
  };
}
