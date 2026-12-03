#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把采集到的 TXT 上传到线上 /api/upload，之后由 auto-import.yml 自动入库。

用法：
  python tools/crawler/upload.py --dir tools/crawler/out
  python tools/crawler/upload.py --dir ... --base https://shenye.72tool.com --pass <密码>

说明：上传接口单批最多 60 个文件，本脚本自动分批；上传成功后目录里的 TXT 会被删除。
"""
import argparse
import glob
import json
import os
import sys

import requests

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

BATCH = 50


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out'))
    ap.add_argument('--base', default='https://shenye.72tool.com')
    ap.add_argument('--pass', dest='password', default=os.environ.get('AD_PASS') or 'shenye2026')
    ap.add_argument('--keep', action='store_true', help='上传后保留本地 TXT')
    args = ap.parse_args()

    files = sorted(glob.glob(os.path.join(args.dir, '*.txt')))
    if not files:
        print('没有待上传的 TXT。')
        return

    url = args.base.rstrip('/') + '/api/upload'
    uploaded, deleted = 0, 0
    for i in range(0, len(files), BATCH):
        batch = files[i:i + BATCH]
        print(f'\n上传第 {i // BATCH + 1} 批：{len(batch)} 个文件')
        multipart = [('files', (os.path.basename(f), open(f, 'rb'), 'text/plain; charset=utf-8')) for f in batch]
        try:
            r = requests.post(url, files=multipart, headers={'X-Ad-Pass': args.password}, timeout=180)
            data = r.json()
        except Exception as e:
            print('请求失败：', e)
            break
        finally:
            for _, tup in multipart:
                tup[1].close()

        print(json.dumps(data, ensure_ascii=False, indent=2)[:4000])
        ok_files = set()
        for item in data.get('results', []):
            if item.get('status') == 'ok':
                ok_files.add(item.get('name'))
        if data.get('ok'):
            for f in batch:
                if os.path.basename(f) in ok_files:
                    uploaded += 1
                    if not args.keep:
                        os.remove(f)
                        deleted += 1
        else:
            print('本批上传未成功，停止后续批次。')
            break

    print(f'\n上传完成：成功 {uploaded} 本，已清理本地 {deleted} 个文件。')
    print('待入库清单已写入 R2，auto-import.yml 将在 10 分钟内自动入库并采集封面。')


if __name__ == '__main__':
    main()
