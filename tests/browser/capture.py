import ctypes
import sys
if sys.platform == 'win32':
    u = ctypes.WinDLL('user32', use_last_error=True)
    u.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
    u.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
    u.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    u.AreDpiAwarenessContextsEqual.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    u.AreDpiAwarenessContextsEqual.restype = ctypes.c_bool
    pmv2 = ctypes.c_void_p(-4)
    if not u.SetProcessDpiAwarenessContext(pmv2) and not u.AreDpiAwarenessContextsEqual(u.GetThreadDpiAwarenessContext(), pmv2):
        raise RuntimeError('PMv2 unavailable')
import base64
import json
import websocket
from PIL import Image
ws = websocket.create_connection(sys.argv[1], suppress_origin=True)
ws.send(json.dumps({'id': 1, 'method': 'Page.captureScreenshot', 'params': {'format': 'png', 'captureBeyondViewport': False}}))
while True:
    response = json.loads(ws.recv())
    if response.get('id') == 1:
        break
ws.close()
with open(sys.argv[2], 'wb') as f:
    f.write(base64.b64decode(response['result']['data']))
with Image.open(sys.argv[2]) as image:
    assert image.size == (int(sys.argv[3]), int(sys.argv[4])), image.size
print('PMv2 CDP viewport capture verified:', sys.argv[2])
