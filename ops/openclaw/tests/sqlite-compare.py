from pathlib import Path
import sys
import ctypes
import ctypes.util
import json
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'migration'))
from compare import digest
sessions=[('a','A'),('b','B')]
data=json.dumps({'role':'tool','text':'Слово'*20000},ensure_ascii=False).encode()
zstd=ctypes.CDLL(ctypes.util.find_library('zstd'))
buf=ctypes.create_string_buffer(len(data))
size=zstd.ZSTD_compress(buf,len(data),data,len(data),3)
other=('B',2,10,'{"ok":true}',None,None)
plain=('A',1,9,data,None,None)
packed=('A',1,9,None,buf.raw[:size],len(data))
result=digest(sessions,[plain,other])
assert digest(sessions,[packed,other])==result
assert digest(sessions,[other,packed])!=result
assert digest(sessions,[plain,('B',2,10,'{"ok":false}',None,None)])!=result
assert digest(sessions[:1],[plain,other])!=result
print('Сравнение учитывает сессии, распаковку, порядок и изменение текста')
