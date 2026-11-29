"""Atomic local case storage. This module has no network or publication actions."""
import json
import os
from pathlib import Path
import shutil
import tempfile


class CaseStore:
    def __init__(self, path):
        self.path = Path(path)

    def load(self):
        if not self.path.exists():
            return []
        data = json.loads(self.path.read_text(encoding='utf-8'))
        if data.get('version') != 1 or not isinstance(data.get('cases'), list):
            raise ValueError('本地图谱记录格式无效；请保留文件并检查，勿覆盖。')
        return data['cases']

    def save(self, cases):
        payload = json.dumps({'version': 1, 'cases': cases}, ensure_ascii=False,
                             allow_nan=False, indent=2)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8',
                                             dir=self.path.parent, delete=False) as f:
                temporary = Path(f.name)
                f.write(payload)
                f.flush()
                os.fsync(f.fileno())
            if self.path.exists():
                shutil.copyfile(self.path, self.path.with_suffix('.json.bak'))
            os.replace(temporary, self.path)
        finally:
            if temporary is not None and temporary.exists():
                temporary.unlink()
