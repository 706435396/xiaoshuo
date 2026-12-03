#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
precheck_txt.py — TXT 上传前自检（防止不可恢复乱码入库）

检查项：
  1) BOM 类型（UTF-8 / UTF-16LE / UTF-16BE）—— 无 BOM 的 UTF-16 站上识别不了，直接判失败
  2) PUA 私用区字符（U+E000-U+F8FF）和 U+FFFD 替换符 —— 这是不可恢复乱码的硬标志
  3) 无 BOM 时比较 UTF-8 / GB18030 解码的常用字密度，给出推荐编码
  4) 双重编码（GBK 字节被当 UTF-8 存）检测
  5) 章节标记数量与首章标题
  6) 文件名合规性（决定书名/作者/分类/封面关键词）

用法：
  python tools/precheck_txt.py <文件或目录> [更多文件...]
  python tools/precheck_txt.py "C:/Users/Administrator/Desktop/待上传"
"""
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

CN_FREQ = set(
    '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞'
)
CHAPTER_RE = re.compile(
    r'^\s*(?:第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章卷回部篇节集]|[Cc]hapter\s+\d+|序章|序言|前言|引言|后记|尾声|楔子|番外|[一二三四五六七八九十百千]+\s*[、﹑.．]|[（(][一二三四五六七八九十百千]+[)）]|\d+\s*[、.．])'
)
PUA_RE = re.compile(r'[\ue000-\uf8ff\ufffd]')


def ratio(s):
    t = s[:4000]
    return (sum(c in CN_FREQ for c in t) / len(t)) if t else 0


def decode_candidates(buf):
    """返回 (编码名, 文本)。"""
    out = []
    if buf.startswith(b'\xef\xbb\xbf'):
        out.append(('UTF-8 BOM', buf[3:].decode('utf-8', 'replace')))
        return out
    if buf.startswith(b'\xff\xfe'):
        out.append(('UTF-16LE BOM', buf[2:].decode('utf-16le', 'replace')))
        return out
    if buf.startswith(b'\xfe\xff'):
        out.append(('UTF-16BE BOM', buf[2:].decode('utf-16be', 'replace')))
        return out
    try:
        out.append(('UTF-8', buf.decode('utf-8', 'strict')))
    except UnicodeDecodeError:
        pass
    out.append(('GB18030', buf.decode('gb18030', 'replace')))
    # 无 BOM UTF-16 的启发式：大量 00 字节交替
    if len(buf) > 100:
        sample = buf[:2000]
        z = sample.count(0)
        if z > len(sample) * 0.25:
            out.append(('UTF-16LE(无BOM,站点不支持)', buf.decode('utf-16le', 'replace')))
    return out


def check_file(path):
    name = os.path.basename(path)
    buf = open(path, 'rb').read()
    print('\n===', name, '|', len(buf), 'bytes ===')

    problems, warns = [], []

    # 文件名
    if not re.search(r'\.txt$', name, re.I):
        problems.append('扩展名不是 .txt')
    if re.search(r'[\\/:*?"<>|]', name):
        problems.append('文件名含 Windows 非法字符')
    if '作者：' in name or '作者:' in name:
        print('  作者字段: 可从文件名提取')

    cands = decode_candidates(buf)
    if not cands:
        problems.append('无法解码：请转存为 UTF-8')
        return problems, warns

    best_name, best_text, best_ratio = None, None, -1
    for enc, text in cands:
        r = ratio(text)
        print('  %-28s 常用字密度 %.3f' % (enc, r))
        if r > best_ratio:
            best_name, best_text, best_ratio = enc, text, r

    if '无BOM' in best_name:
        problems.append('无 BOM 的 UTF-16：站点无法识别，请另存为带 BOM 的 UTF-16 或 UTF-8')

    # PUA / U+FFFD：不可恢复乱码硬标志
    bad = PUA_RE.findall(best_text)
    if bad:
        problems.append('含 %d 个私用区/替换符字符（U+E000-U+F8FF / U+FFFD）——不可恢复乱码，将被删书' % len(bad))
        m = PUA_RE.search(best_text)
        if m:
            ctx = best_text[max(0, m.start()-25):m.end()+25].replace('\n', ' ')
            print('  乱码样例:', repr(ctx))

    # 常用字密度过低
    if best_ratio < 0.08:
        if re.search(r'[\u4e00-\u9fff]', best_text[:2000]):
            warns.append('常用字密度偏低（%.3f），可能是双重编码或方言/生僻字较多' % best_ratio)
            # 双重编码检测：把文本按 GBK 编回字节再解 UTF-8
            try:
                fixed = best_text.encode('gb18030').decode('utf-8')
                if ratio(fixed) > best_ratio + 0.15:
                    problems.append('疑似双重编码（GBK 被当 UTF-8 存）：建议转存为 UTF-8')
            except Exception:
                pass
        else:
            warns.append('常用字密度 %.3f，正文可能不是中文' % best_ratio)

    # 章节标记
    lines = best_text.splitlines()
    marks = [l.strip() for l in lines if CHAPTER_RE.match(l)]
    print('  章节标记: %d 个' % len(marks), ('| 首章: ' + marks[0][:30]) if marks else '')
    if not marks:
        warns.append('未识别到章节标记，阅读页会按 2000 字自动分段（建议每章标题独立成行，如「第1章 xxx」）')

    if len(lines) < 3:
        warns.append('正文行数过少')

    return problems, warns


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        sys.exit(1)

    files = []
    for a in args:
        if os.path.isdir(a):
            for root, _, names in os.walk(a):
                for n in names:
                    if n.lower().endswith('.txt'):
                        files.append(os.path.join(root, n))
        else:
            files.append(a)

    fatal, warning = 0, 0
    for f in files:
        p, w = check_file(f)
        fatal += len(p)
        warning += len(w)
        for x in p:
            print('  [禁止]', x)
        for x in w:
            print('  [提醒]', x)

    print('\n===== 汇总: %d 个文件 | 禁止项 %d | 提醒 %d =====' % (len(files), fatal, warning))
    if fatal:
        print('存在禁止项：请先转码/改名，不要入库。')
        sys.exit(2)
    print('可以入库。')


if __name__ == '__main__':
    main()
