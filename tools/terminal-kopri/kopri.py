#!/usr/bin/env python3
"""
adone ↔ Face ID terminali (Hikvision) ko'prigi. Terminal bilan bir tarmoqdagi kompyuterda har 2 daqiqada ishlaydi (launchd):
  1) adone'dan ro'yxat: GET <server>/api/terminal/sync/<qurilma kaliti> → faol xodimlar (raqam, ism, yuz manbalari) + o'chiriladigan raqamlar;
  2) terminaldagi odamlar (ISAPI UserInfo/Search) bilan solishtiradi;
  3) yo'q xodimni qo'shadi, ismi o'zgarganini yangilaydi, o'chirilganini o'chiradi;
  4) yuzi yo'q xodimga yuz yozadi: manba videodan kadrlar (ffmpeg) → Apple Vision eng sifatli yuz (facecrop) → FDLib/FaceDataRecord.
Sirlar Keychain'da (faylga yozilmaydi): `adone-kopri`/`kalit` — qurilma kaliti, `adone-terminal`/<login> — terminal paroli (egasi kiritadi).
Yuz rasmlari faqat vaqtinchalik papkada, ishdan keyin o'chiriladi. Holat: ~/Library/Application Support/adone-kopri/holat.json, jurnal: ~/Library/Logs/adone-kopri.log
"""
import json, os, re, shutil, subprocess, sys, tempfile, time, uuid
import urllib.request, urllib.error
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = Path.home() / 'Library/Application Support/adone-kopri'
STATE = APP / 'holat.json'
CONFIG = APP / 'sozlama.json'
DEFAULTS = {
    'server': 'https://app.adone.uz',
    'terminal_mac': '48:bc:0e:06:78:26',
    'terminal_login': 'admin',
    'terminal_ip': '',
    'door_until': '2036-12-31T23:59:59',
    'face_retry_hours': 6,
}
FACECROP = APP / 'facecrop'
FFMPEG = shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg'


def log(msg):
    print(f"{datetime.now():%Y-%m-%d %H:%M:%S} {msg}", flush=True)


def keychain(service, account):
    r = subprocess.run(['security', 'find-generic-password', '-s', service, '-a', account, '-w'], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def load(p, default):
    try:
        return json.loads(p.read_text())
    except Exception:
        return default


# ---------- terminal (ISAPI, digest) ----------

class Terminal:
    def __init__(self, ip, login, password):
        self.base = f'http://{ip}'
        mgr = urllib.request.HTTPPasswordMgrWithDefaultRealm()
        mgr.add_password(None, self.base, login, password)
        self.opener = urllib.request.build_opener(urllib.request.HTTPDigestAuthHandler(mgr))

    def call(self, method, path, body=None, ctype='application/json', timeout=20):
        data = body if isinstance(body, (bytes, type(None))) else json.dumps(body, ensure_ascii=False).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={'Content-Type': ctype} if data else {})
        try:
            with self.opener.open(req, timeout=timeout) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return json.loads(raw)
            except Exception:
                return {'statusCode': e.code, 'statusString': raw[:200].decode(errors='replace')}
        try:
            return json.loads(raw)
        except Exception:
            return {'raw': raw[:200].decode(errors='replace')}

    def alive(self):
        r = self.call('GET', '/ISAPI/System/deviceInfo?format=json', timeout=5)
        return 'DeviceInfo' in r or 'deviceName' in json.dumps(r)

    def users(self):
        out, pos = {}, 0
        while True:
            r = self.call('POST', '/ISAPI/AccessControl/UserInfo/Search?format=json',
                          {'UserInfoSearchCond': {'searchID': uuid.uuid4().hex, 'searchResultPosition': pos, 'maxResults': 30}})
            s = r.get('UserInfoSearch') or {}
            for u in s.get('UserInfo') or []:
                out[str(u.get('employeeNo'))] = u
            n = int(s.get('numOfMatches') or 0)
            pos += n
            if n == 0 or s.get('responseStatusStrg') != 'MORE':
                return out

    def user_body(self, code, name, until):
        return {'UserInfo': {
            'employeeNo': code, 'name': name[:32], 'userType': 'normal',
            'Valid': {'enable': True, 'beginTime': '2026-01-01T00:00:00', 'endTime': until, 'timeType': 'local'},
            'doorRight': '1', 'RightPlan': [{'doorNo': 1, 'planTemplateNo': '1'}],
        }}

    def add_user(self, code, name, until):
        return self.call('POST', '/ISAPI/AccessControl/UserInfo/Record?format=json', self.user_body(code, name, until))

    def modify_user(self, code, name, until):
        return self.call('PUT', '/ISAPI/AccessControl/UserInfo/Modify?format=json', self.user_body(code, name, until))

    def delete_user(self, code):
        return self.call('PUT', '/ISAPI/AccessControl/UserInfo/Delete?format=json', {'UserInfoDelCond': {'EmployeeNoList': [{'employeeNo': code}]}})

    def add_face(self, code, jpeg):
        b = uuid.uuid4().hex
        meta = json.dumps({'faceLibType': 'blackFD', 'FDID': '1', 'FPID': code})
        body = (f'--{b}\r\nContent-Disposition: form-data; name="FaceDataRecord"\r\nContent-Type: application/json\r\n\r\n{meta}\r\n'
                f'--{b}\r\nContent-Disposition: form-data; name="img"; filename="face.jpg"\r\nContent-Type: image/jpeg\r\n\r\n').encode() + jpeg + f'\r\n--{b}--\r\n'.encode()
        return self.call('POST', '/ISAPI/Intelligent/FDLib/FaceDataRecord?format=json', body, ctype=f'multipart/form-data; boundary={b}', timeout=30)


def ok(r):
    return str(r.get('statusCode', '')) == '1' or r.get('statusString') == 'OK'


def find_ip(mac, cached):
    """Terminal DHCP'da — manzil o'zgarishi mumkin: avval eslab qolingan, keyin tarmoqdan MAC bo'yicha qidiradi."""
    want = ':'.join(f'{int(x, 16):x}' for x in mac.split(':'))

    def from_arp():
        out = subprocess.run(['arp', '-an'], capture_output=True, text=True).stdout
        for line in out.splitlines():
            m = re.search(r'\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f:]+)', line)
            if m and ':'.join(f'{int(x, 16):x}' for x in m.group(2).split(':')) == want:
                return m.group(1)
        return None

    ip = from_arp()
    if ip:
        return ip
    if cached:
        subprocess.run(['ping', '-c1', '-W', '500', cached], capture_output=True)
        ip = from_arp()
        if ip:
            return ip
    me = subprocess.run(['ipconfig', 'getifaddr', 'en0'], capture_output=True, text=True).stdout.strip() or \
         subprocess.run(['ipconfig', 'getifaddr', 'en1'], capture_output=True, text=True).stdout.strip()
    if not me:
        return None
    net = me.rsplit('.', 1)[0]
    procs = [subprocess.Popen(['ping', '-c1', '-W', '300', f'{net}.{i}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) for i in range(1, 255)]
    for p in procs:
        p.wait()
    return from_arp()


# ---------- adone ----------

def http_get(url, timeout=30):
    req = urllib.request.Request(url, headers={'User-Agent': 'adone-kopri/1'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def best_face(server, key, sources, tmp):
    """Manbalardan kadrlar → Apple Vision sifati bo'yicha saralangan yuz JPEG'lari (eng yaxshisi birinchi)."""
    cands = []
    for s in sources:
        try:
            raw = http_get(f"{server}/api/terminal/sync/{key}/media/{s['id']}", timeout=60)
        except Exception as e:
            log(f"  manba {s['id'][:8]} olinmadi: {e}")
            continue
        src = tmp / f"{s['id']}.bin"
        src.write_bytes(raw)
        frames = []
        if s['mime'].startswith('video/'):
            pat = tmp / f"{s['id']}-%02d.jpg"
            subprocess.run([FFMPEG, '-v', 'error', '-i', str(src), '-vf', 'fps=2', '-frames:v', '8', '-q:v', '2', str(pat)], capture_output=True)
            frames = sorted(tmp.glob(f"{s['id']}-*.jpg"))
        else:
            jpg = tmp / f"{s['id']}-00.jpg"
            subprocess.run(['sips', '-s', 'format', 'jpeg', str(src), '--out', str(jpg)], capture_output=True)
            frames = [jpg] if jpg.exists() else []
        for f in frames:
            out = f.with_name(f.stem + '-face.jpg')
            r = subprocess.run([str(FACECROP), str(f), str(out)], capture_output=True, text=True)
            try:
                q = float(r.stdout.strip() or 0)
            except ValueError:
                q = 0
            if q > 0 and out.exists():
                cands.append((q, out))
    cands.sort(key=lambda x: -x[0])
    return cands


def main():
    APP.mkdir(parents=True, exist_ok=True)
    cfg = {**DEFAULTS, **load(CONFIG, {})}
    state = load(STATE, {'faces': {}, 'failed': {}})
    key = os.environ.get('KOPRI_KALIT') or keychain('adone-kopri', 'kalit')
    if os.environ.get('KOPRI_SERVER'):
        cfg['server'] = os.environ['KOPRI_SERVER']
    if '--sinov' in sys.argv:  # terminalsiz: ro'yxat + yuz tanlash (birinchi 3 xodim)
        data = json.loads(http_get(f"{cfg['server']}/api/terminal/sync/{key}"))
        log(f"adone: {len(data['people'])} faol, o'chiriladigan {data['remove']}")
        for p in data['people'][:3]:
            with tempfile.TemporaryDirectory(prefix='adone-kopri-') as d:
                c = best_face(cfg['server'], key, p['sources'], Path(d))
                log(f"  {p['code']} {p['name']}: manba {len(p['sources'])}, yuzli kadr {len(c)}, eng yaxshi {c[0][0] if c else '-'}")
        return 0
    pwd = keychain('adone-terminal', cfg['terminal_login'])
    if not key or not pwd:
        log('Keychain\'da sir yo\'q: ' + ', '.join(x for x, v in (('adone-kopri/kalit', key), (f"adone-terminal/{cfg['terminal_login']}", pwd)) if not v))
        return 2
    try:
        data = json.loads(http_get(f"{cfg['server']}/api/terminal/sync/{key}"))
    except Exception as e:
        log(f'adone ro\'yxati olinmadi: {e}')
        return 1
    ip = find_ip(cfg['terminal_mac'], cfg.get('terminal_ip'))
    if not ip:
        log('terminal tarmoqda topilmadi (bu kompyuter do\'kon tarmog\'ida emasmi?)')
        return 1
    t = Terminal(ip, cfg['terminal_login'], pwd)
    if not t.alive():
        log(f'terminal {ip} javob bermadi yoki parol noto\'g\'ri')
        return 1
    if ip != cfg.get('terminal_ip'):
        cfg['terminal_ip'] = ip
        CONFIG.write_text(json.dumps(cfg, ensure_ascii=False, indent=2))

    on = t.users()
    changed = 0
    for code in data['remove']:
        if code in on:
            r = t.delete_user(code)
            log(f"o'chirildi {code} {on[code].get('name')}: {'ok' if ok(r) else r}")
            state['faces'].pop(code, None)
            changed += 1
    for p in data['people']:
        code, name = p['code'], p['name']
        u = on.get(code)
        if not u:
            r = t.add_user(code, name, cfg['door_until'])
            log(f"qo'shildi {code} {name}: {'ok' if ok(r) else r}")
            if not ok(r):
                continue
            u = {'numOfFace': 0}
            changed += 1
        elif u.get('name') != name[:32]:
            r = t.modify_user(code, name, cfg['door_until'])
            log(f"ism yangilandi {code} {u.get('name')} → {name}: {'ok' if ok(r) else r}")
        if int(u.get('numOfFace') or 0) > 0:
            continue
        last = state['failed'].get(code)
        if last and time.time() - last['at'] < cfg['face_retry_hours'] * 3600 and last.get('sources') == [s['id'] for s in p['sources']]:
            continue
        if not p['sources']:
            if not last:
                log(f'yuz manbasi yo\'q {code} {name} — xodim botda yuz namunasini yuborishi yoki terminal oldida qo\'lda qo\'shish kerak')
            state['failed'][code] = {'at': time.time(), 'sources': [], 'why': 'manba yo\'q'}
            continue
        with tempfile.TemporaryDirectory(prefix='adone-kopri-') as d:
            cands = best_face(cfg['server'], key, p['sources'], Path(d))
            done = False
            for q, f in cands[:5]:
                r = t.add_face(code, f.read_bytes())
                if ok(r):
                    log(f'yuz yozildi {code} {name} (sifat {q:.2f})')
                    state['faces'][code] = {'at': time.time(), 'quality': q}
                    state['failed'].pop(code, None)
                    done = True
                    changed += 1
                    break
                log(f'  yuz qabul qilinmadi {code} (sifat {q:.2f}): {r.get("subStatusCode") or r.get("statusString") or r}')
            if not done:
                why = 'kadrda yuz topilmadi' if not cands else 'terminal yuzni qabul qilmadi'
                log(f'yuz yozilmadi {code} {name}: {why}')
                state['failed'][code] = {'at': time.time(), 'sources': [s['id'] for s in p['sources']], 'why': why}
    state['last_run'] = {'at': datetime.now().isoformat(timespec='seconds'), 'ip': ip, 'terminal_people': len(on), 'adone_people': len(data['people']), 'changed': changed}
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2))
    if changed:
        log(f'tayyor: {changed} o\'zgarish, terminalda {len(on)} → adone faol {len(data["people"])}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
