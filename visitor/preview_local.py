"""Preview the visitor frontend with a loopback-only, writable local graph."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent

def main():
    python = ROOT / '.graph-venv' / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    vite = ROOT / 'web/node_modules/vite/bin/vite.js'
    node = shutil.which('node')
    if not python.exists() or not vite.exists() or not node:
        raise SystemExit('Missing graph Python environment or web dependencies.')
    flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
    graph = subprocess.Popen([str(python), 'start_local.py'], cwd=ROOT/'graph',
                             stdout=subprocess.PIPE, text=True, creationflags=flags)
    frontend = None
    shared = None
    try:
        port = int(graph.stdout.readline().strip())
        if not 1 <= port <= 65535:
            raise RuntimeError('Invalid local graph port')
        env = os.environ.copy()
        env['VITE_LOCAL_GRAPH_URL'] = f'http://127.0.0.1:{port}/'
        shared = subprocess.Popen([sys.executable, 'shared_reports.py'], cwd=ROOT,
                                  stdout=subprocess.PIPE, text=True, creationflags=flags)
        shared_port = int(shared.stdout.readline().strip())
        env['LOCAL_SHARED_ORIGIN'] = f'http://127.0.0.1:{shared_port}'
        env['VITE_SHARED_REPORTS_ENABLED'] = '1'
        print(f'Local graph management: {env["VITE_LOCAL_GRAPH_URL"]}', flush=True)
        print('Local frontend: http://127.0.0.1:4323/', flush=True)
        print('Local changes only. No GitHub push or model call is performed.', flush=True)
        frontend = subprocess.Popen([node, str(vite), '--host', '127.0.0.1', '--port', '4323',
                                     '--strictPort', '--mode', 'visitor'], cwd=ROOT/'web',
                                    env=env, creationflags=flags)
        frontend.wait()
    except KeyboardInterrupt:
        pass
    finally:
        for process in (frontend, graph, shared):
            if process is not None and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()

if __name__ == '__main__':
    main()
