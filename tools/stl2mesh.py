# Binary STL -> compact indexed mesh for the web app.
# Format: "FMS1", uint32 vertex count, uint32 face count, float32 scale,
# int16 xyz per vertex (mm / scale), uint16 (or uint32 if >65535 verts) 3 indices per face.
import sys, struct, numpy as np
src, dst = sys.argv[1], sys.argv[2]
d = open(src, 'rb').read(); n = int.from_bytes(d[80:84], 'little')
a = np.frombuffer(d[84:84 + n * 50], dtype=np.dtype([('n', '<f4', 3), ('v', '<f4', (3, 3)), ('a', '<u2')]))
S = 0.005
q = np.round(a['v'].reshape(-1, 3) / S).astype(np.int32)
assert np.abs(q).max() < 32767
u, inv = np.unique(q, axis=0, return_inverse=True)
idx = inv.reshape(-1, 3)
keep = (idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])
idx = idx[keep]
it = '<u2' if len(u) < 65536 else '<u4'
with open(dst, 'wb') as f:
    f.write(b'FMS1' + struct.pack('<IIf', len(u), len(idx), S))
    f.write(u.astype('<i2').tobytes()); f.write(idx.astype(it).tobytes())
print(dst, len(u), len(idx), 'faces dropped', n - len(idx))
