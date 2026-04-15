import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import tempfile
import time

REPO = pathlib.Path('/Users/jirong.you/workspace/others/opencc/opencc')
ANSI = re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\].*?(?:\x07|\x1b\\)')
CONTROLS = re.compile(r'[\x00-\x09\x0b-\x1f\x7f]')


def clean(text: str) -> str:
    return CONTROLS.sub('', ANSI.sub('', text)).lower().replace('\xa0', ' ')


def run(cmd, cfg, timeout=120):
    proc = subprocess.run(
        cmd,
        cwd=REPO,
        env={**os.environ, 'CLAUDE_CONFIG_DIR': str(cfg)},
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError(f'cmd failed: {cmd}\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}')
    return proc


def start_server(cfg):
    log = open(cfg / 'server.log', 'a')
    server = subprocess.Popen(
        ['node', 'dist/opencc.js', 'serve', '--port', '0', '--auth-token', 'smoke-token'],
        cwd=REPO,
        env={**os.environ, 'CLAUDE_CONFIG_DIR': str(cfg)},
        stdout=log,
        stderr=log,
        text=True,
    )
    lock = cfg / 'direct-connect-server.json'
    for _ in range(200):
        if lock.exists():
            data = json.loads(lock.read_text())
            if data.get('pid') == server.pid:
                return server, log, data
        time.sleep(0.05)
    raise RuntimeError('server lock not ready')


def stop_server(server, log):
    if server and server.poll() is None:
        server.send_signal(signal.SIGTERM)
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait(timeout=5)
    if log:
        log.close()


def create_session(cfg, *args):
    proc = run(['node', 'dist/opencc.js', 'session', 'create', '--cwd', str(REPO), *args], cfg)
    return json.loads(proc.stdout)['session_id']


def inspect_session(cfg, session_id):
    proc = run(['node', 'dist/opencc.js', 'session', 'inspect', session_id], cfg)
    return json.loads(proc.stdout)


def attach_snapshot(cfg, session_id, wait_s=10):
    attach = subprocess.Popen(
        ['script', '-q', '/dev/null', 'node', 'dist/opencc.js', 'attach', session_id],
        cwd=REPO,
        env={**os.environ, 'CLAUDE_CONFIG_DIR': str(cfg), 'TERM': 'xterm-256color'},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(wait_s)
    attach.send_signal(signal.SIGTERM)
    out, _ = attach.communicate(timeout=10)
    return clean(out)


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def expect_mode(text, mode):
    if mode == 'default':
        expect('accepteditsmodeon' not in text and 'planmodemodeon' not in text and 'lanemodeon' not in text, text[:3000])
        return
    mapping = {'acceptEdits': 'accepteditsmodeon', 'plan': 'planmodemodeon', 'lane': 'lanemodeon'}
    expect(mapping[mode] in text.replace(' ', ''), text[:3000])


def expect_effort(text, effort):
    compact = text.replace(' ', '')
    expect(any(n in compact for n in [f'●{effort}·/effort', f'○{effort}·/effort']), text[:3000])


def expect_model(value, model):
    if model == 'sonnet':
        expect('sonnet' in value, value)
    elif model == 'opus':
        expect('opus' in value, value)
    else:
        expect(value == model, value)


def main():
    cfg = pathlib.Path(tempfile.mkdtemp(prefix='opencc-e2e-', dir='/tmp'))
    print('CFG', cfg)
    server = log = None
    try:
        server, log, _ = start_server(cfg)

        # defaults
        sid_default = create_session(cfg)
        default_inspect = inspect_session(cfg, sid_default)
        default_mode = default_inspect['indexed'].get('permissionMode') or 'default'
        default_effort = default_inspect['indexed'].get('effort') or default_inspect['live'].get('effort') or 'high'
        expect(default_inspect['live'] is not None, default_inspect)
        expect(default_inspect['live'].get('permissionMode') == default_mode, default_inspect)
        _default_ui = attach_snapshot(cfg, sid_default)

        # explicit sessions
        scenarios = [
            ('acceptEdits', 'sonnet', 'high'),
            ('plan', 'sonnet', 'high'),
            ('lane', 'opus', 'low'),
        ]
        session_ids = {}
        for mode, model, effort in scenarios:
            sid = create_session(cfg, '--permission-mode', mode, '--model', model, '--effort', effort)
            session_ids[(mode, model, effort)] = sid
            ins = inspect_session(cfg, sid)
            expect(ins['indexed']['permissionMode'] == mode, ins)
            expect_model(ins['indexed']['model'], model)
            expect(ins['indexed']['effort'] == effort, ins)
            ui = attach_snapshot(cfg, sid)
            if ui:
                expect_effort(ui, effort)

        # isolation
        sid_a = session_ids[('plan', 'sonnet', 'high')]
        sid_b = session_ids[('lane', 'opus', 'low')]
        ui_a = attach_snapshot(cfg, sid_a)
        ui_b = attach_snapshot(cfg, sid_b)
        expect_mode(ui_a, 'plan')
        expect_effort(ui_a, 'high')
        expect('lanemodeon' not in ui_a, ui_a)
        expect_mode(ui_b, 'lane')
        expect_effort(ui_b, 'low')
        expect('planmodemodeon' not in ui_b, ui_b)

        # stop / restart / list / inspect / attach
        stop_server(server, log)
        server = log = None
        list_after_stop = run(['node', 'dist/opencc.js', 'session', 'list'], cfg).stdout
        expect(sid_a in list_after_stop and sid_b in list_after_stop and 'stopped-by-service' in list_after_stop, list_after_stop)

        server, log, _ = start_server(cfg)
        for mode, model, effort in scenarios:
            sid = session_ids[(mode, model, effort)]
            ins = inspect_session(cfg, sid)
            expect(ins['indexed']['permissionMode'] == mode, ins)
            expect_model(ins['indexed']['model'], model)
            expect(ins['indexed']['effort'] == effort, ins)
            expect(ins['live'] is not None, ins)
            ui = attach_snapshot(cfg, sid)
            if ui:
                expect_effort(ui, effort)

        # native resume after stop
        stop_server(server, log)
        server = log = None
        print('E2E_OK')
    finally:
        try:
            stop_server(server, log)
        finally:
            shutil.rmtree(cfg, ignore_errors=True)


if __name__ == '__main__':
    main()
