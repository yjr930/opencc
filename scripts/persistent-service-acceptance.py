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
        raise RuntimeError(
            f'cmd failed: {cmd}\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}'
        )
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


def assert_true(cond, msg):
    if not cond:
        raise AssertionError(msg)


def expect_effort(text, expected):
    compact = text.replace(' ', '')
    assert_true(
        any(n in compact for n in [f'●{expected}·/effort', f'○{expected}·/effort']),
        f'missing effort {expected}\n---\n{text[:3000]}',
    )


def expect_model(inspected_value, expected_value):
    if expected_value == 'sonnet':
        assert_true('sonnet' in inspected_value, f'model mismatch: {inspected_value}')
        return
    if expected_value == 'opus':
        assert_true('opus' in inspected_value, f'model mismatch: {inspected_value}')
        return
    assert_true(inspected_value == expected_value, f'model mismatch: {inspected_value} != {expected_value}')


def main():
    cfg = pathlib.Path(tempfile.mkdtemp(prefix='opencc-acceptance-', dir='/tmp'))
    print('CFG', cfg)
    server = log = None
    try:
        server, log, _ = start_server(cfg)

        sid_default = create_session(cfg)
        default_inspect = inspect_session(cfg, sid_default)
        default_mode = default_inspect['indexed'].get('permissionMode') or 'default'
        default_effort = default_inspect['indexed'].get('effort') or default_inspect['live'].get('effort') or 'high'
        assert_true(default_inspect['live'] is not None, f'default live session missing: {default_inspect}')
        assert_true(default_inspect['live'].get('permissionMode') == default_mode, f'default live mode mismatch: {default_inspect}')
        default_ui = attach_snapshot(cfg, sid_default)
        if default_ui:
            expect_effort(default_ui, default_effort)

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
            assert_true(ins['indexed']['permissionMode'] == mode, f'indexed mode mismatch: {ins}')
            expect_model(ins['indexed']['model'], model)
            assert_true(ins['indexed']['effort'] == effort, f'indexed effort mismatch: {ins}')
            assert_true(ins['live']['permissionMode'] == mode, f'live mode mismatch: {ins}')
            expect_model(ins['live']['model'], model)
            assert_true(ins['live']['effort'] == effort, f'live effort mismatch: {ins}')
            ui = attach_snapshot(cfg, sid)
            if ui:
                expect_effort(ui, effort)

        sid_a = session_ids[('plan', 'sonnet', 'high')]
        sid_b = session_ids[('lane', 'opus', 'low')]
        ins_a = inspect_session(cfg, sid_a)
        ins_b = inspect_session(cfg, sid_b)
        assert_true(ins_a['indexed']['permissionMode'] == 'plan', ins_a)
        assert_true(ins_b['indexed']['permissionMode'] == 'lane', ins_b)
        expect_model(ins_a['indexed']['model'], 'sonnet')
        expect_model(ins_b['indexed']['model'], 'opus')
        assert_true(ins_a['indexed']['effort'] == 'high', ins_a)
        assert_true(ins_b['indexed']['effort'] == 'low', ins_b)

        stop_server(server, log)
        server = log = None

        list_out = run(['node', 'dist/opencc.js', 'session', 'list'], cfg).stdout
        assert_true(sid_a in list_out and sid_b in list_out and 'stopped-by-service' in list_out, list_out)

        server, log, _ = start_server(cfg)
        for mode, model, effort in scenarios:
            sid = session_ids[(mode, model, effort)]
            ins = inspect_session(cfg, sid)
            assert_true(ins['indexed']['permissionMode'] == mode, f'restart indexed mode mismatch: {ins}')
            expect_model(ins['indexed']['model'], model)
            assert_true(ins['indexed']['effort'] == effort, f'restart indexed effort mismatch: {ins}')
            assert_true(ins['live'] is not None, ins)
            assert_true(ins['live']['permissionMode'] == mode, f'restart live mode mismatch: {ins}')
            expect_model(ins['live']['model'], model)
            assert_true(ins['live']['effort'] == effort, f'restart live effort mismatch: {ins}')
            ui = attach_snapshot(cfg, sid)
            if ui:
                expect_effort(ui, effort)

        stop_server(server, log)
        server = log = None

        print('FULL_ACCEPTANCE_OK')
    finally:
        try:
            stop_server(server, log)
        finally:
            shutil.rmtree(cfg, ignore_errors=True)


if __name__ == '__main__':
    main()
