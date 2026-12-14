"""Выполняется без сети в образе OpenClaw с томами только этого профиля."""
from pathlib import Path
import os
import shutil
import sys

from recovery import create, restore, credentials
from layout import inspect_layout

os.umask(0o077)
root = Path('/profile')
tmp = Path('/transfer')
checked = tmp/'checked'
archive = tmp/'snapshot.tar.gz'
if sys.argv[1]=='create':
    create(root,archive)
    restore(archive,checked)
elif sys.argv[1]=='restore':
    if len(sys.argv)==3:
        # Повторяем только свой прерванный этап. Обычное восстановление
        # никогда не дописывает существующую установку.
        if Path('/init/.transition').read_text()!=sys.argv[2]:
            raise ValueError('Постороннее назначение.')
    elif any((root/'workspace').iterdir()) or any((root/'state').iterdir()) or any(Path('/init').iterdir()):
        raise ValueError('Назначение уже использовалось.')
    restore(archive,checked)
    source = credentials(checked)
    for name in ['state','workspace','live']:
        (checked/name/'.stack-volume').unlink(missing_ok=True)
        shutil.copytree(checked/name,root/name,dirs_exist_ok=True)
    credentials(root,source)
    credentials(root)
    if inspect_layout(root)!='sqlite':
        raise ValueError('Некорректная установка')
else:
    sys.exit(2)
