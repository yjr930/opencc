import json
import os
import pathlib
import shutil
import signal
import subprocess
import tempfile
import time

REPO = pathlib.Path('/Users/jirong.you/workspace/others/opencc/opencc')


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


def main():
    cfg = pathlib.Path(tempfile.mkdtemp(prefix='opencc-runtime-settings-', dir='/tmp'))
    server = log = None
    try:
        server, log, _ = start_server(cfg)
        created = run(
            [
                'node',
                'dist/opencc.js',
                'session',
                'create',
                '--cwd',
                str(REPO),
                '--permission-mode',
                'plan',
                '--model',
                'sonnet',
                '--effort',
                'high',
            ],
            cfg,
        )
        session_id = json.loads(created.stdout)['session_id']
        inspected = json.loads(run(['node', 'dist/opencc.js', 'session', 'inspect', session_id], cfg).stdout)
        if inspected['indexed']['permissionMode'] != 'plan':
            raise AssertionError(inspected)
        if 'sonnet' not in inspected['indexed']['model']:
            raise AssertionError(inspected)
        if inspected['indexed']['effort'] != 'high':
            raise AssertionError(inspected)
        print('RUNTIME_SETTINGS_BASELINE_OK')
    finally:
        try:
            stop_server(server, log)
        finally:
            shutil.rmtree(cfg, ignore_errors=True)


if __name__ == '__main__':
    main()
