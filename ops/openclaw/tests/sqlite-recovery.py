from pathlib import Path
import runpy
import tarfile
from tempfile import TemporaryDirectory
helpers=runpy.run_path(str(Path(__file__).with_name('storage-layout.py')))
from recovery import create,restore,inventory
base=helpers['base']
rejects=helpers['rejects']
with TemporaryDirectory() as tmp:
    folder=Path(tmp)
    source=folder/'источник'
    base(source)
    archive=folder/'test.tar.gz'
    (source/'workspace/Отчёт.pdf').write_bytes(b'123')
    create(source,archive)
    restored=folder/'копия'
    restore(archive,restored)
    assert inventory(source)==inventory(restored)
    rejects(lambda:restore(archive,restored))
    (source/'state/vk-private-delivery.sqlite').unlink()
    rejects(lambda:create(source,folder/'bad'))
    (source/'workspace/link').symlink_to(archive)
    rejects(lambda:inventory(source))
    archive.write_bytes(archive.read_bytes()[:150])
    try:restore(archive,folder/'broken')
    except (OSError,EOFError,tarfile.TarError,ValueError):pass
    else:raise AssertionError('truncated')
    assert not (folder/'broken').exists()
    print('Проверены архив, обрыв, неполный комплект, ссылка и повторный импорт')
