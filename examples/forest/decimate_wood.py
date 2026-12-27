"""Decimate the wood of an exported tree into every tier in one pass.

python decimate_wood.py <dir> --decimate PATH [--workers 10]

Uses Decimator from the decimate project through a subclass; that project is not changed. Branches are separate
connected components, so each is collapsed in its own process. Without the
pixel guard the components do not interact, so merging the collapse logs by
running-maximum cost gives the same order as one global heap.
Decimator tracks positions and UVs only. Normals, colours and the shader
attributes are interpolated from the nearest source vertices of the same
branch, matched on position and UV so a bark seam does not blend.
"""
import argparse, heapq, json, math, os, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True


def load_sd(path):
    sys.path.insert(0, path)
    import silhouette_decimate
    return silhouette_decimate


def dist_point_line(x, a, b):
    """sd.dist_point_line in scalar arithmetic. Same formula, much less overhead."""
    ax, ay, az = float(a[0]), float(a[1]), float(a[2])
    ux, uy, uz = float(b[0]) - ax, float(b[1]) - ay, float(b[2]) - az
    wx, wy, wz = float(x[0]) - ax, float(x[1]) - ay, float(x[2]) - az
    n = math.sqrt(ux * ux + uy * uy + uz * uz)
    if n < 1e-12:
        return math.sqrt(wx * wx + wy * wy + wz * wz)
    cx, cy, cz = uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx
    return math.sqrt(cx * cx + cy * cy + cz * cz) / n


def tri_area(a, b, c):
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    x, y, z = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
    return 0.5 * math.sqrt(x * x + y * y + z * z)


def branch_decimator(sd, grow_w):
    sd.dist_point_line = dist_point_line   # this process only

    class Branch(sd.Decimator):
        """Decimator with two changes for thin tubes, and a cache that does not change results.

        1. The quadric of a thin tube is almost flat along its axis, so the solved
           optimum can land far from the edge. It is used only within one edge
           length of the edge midpoint.
        2. A collapse that adds surface pays grow_w times the added mean projected
           area (area / 4). On a curved twig a collapse fills the space between the
           curve and its chord, which turns the twig into a wide blade. The other
           terms price lost coverage, not added coverage.
        """
        def __init__(self, *a):
            self.cache = {}
            super().__init__(*a)

        def edge_weight(self, a, b):
            key = (a, b) if a < b else (b, a)
            w = self.cache.get(key)
            if w is None:
                w = self.cache[key] = super().edge_weight(a, b)
            return w

        def commit_collapse(self, *a):
            self.fresh = False
            return super().commit_collapse(*a)

        def push_edge(self, u, v):
            if not getattr(self, 'fresh', True):   # first push after a collapse
                self.cache.clear()
                self.fresh = True
            super().push_edge(u, v)

        def collapse_cost(self, u, v):
            Q = self.Q[u] + self.Q[v]
            vu, vv = self.V[u], self.V[v]
            mid, L = 0.5 * (vu + vv), float(np.linalg.norm(vu - vv))
            candidates = [(vu, 1.0), (vv, 1.0), (mid, 0.5)]   # 0.5 is decimate's midpoint bias
            A = Q[:3, :3]
            if abs(np.linalg.det(A)) > 1e-10:
                best = np.linalg.solve(A, -Q[:3, 3])
                if np.linalg.norm(best - mid) <= L:
                    candidates.insert(0, (best, 1.0))
            feats = []
            for x, other in ((u, v), (v, u)):
                for d in self.vneighbors(x) - {other}:
                    w = self.edge_weight(x, d)
                    if w > 1e-9:
                        feats.append((self.V[x], self.V[d], w))
            before, ring = 0.0, []
            if grow_w > 0:
                for fi in self.vfaces[u] | self.vfaces[v]:
                    f = self.F[fi]
                    p = [self.V[x].tolist() for x in f]
                    before += tri_area(*p)
                    moved = [x == u or x == v for x in f]
                    if sum(moved) == 1:   # faces with both ends collapse away
                        ring.append((p, moved.index(True)))
            out = None
            for p, bias in candidates:
                h = np.append(p, 1.0)
                e = max(float(h @ Q @ h), 0.0)
                for px, pd, w in feats:
                    e += w * L * dist_point_line(px, p, pd)
                e *= bias
                if grow_w > 0:
                    q, after = p.tolist(), 0.0
                    for t, k in ring:
                        after += tri_area(q, t[(k + 1) % 3], t[(k + 2) % 3])
                    e += grow_w * max(0.0, after - before) / 4
                if out is None or e < out[0]:
                    out = (e, p)
            return out
    return Branch


REMOVE = -1


def collapse_all(job):
    """Collapse one branch as far as it goes. Returns [(cost, u, v, pos, faces_removed)].

    Removing the whole branch is priced as drop_w times its mean projected
    area (surface area / 4), the same units as --px-w. Without this the
    smallest twigs can never go, and the budget is taken from the trunk.
    """
    path, V, F, FUV, args = job
    sd = load_sd(path)
    views = sd.make_views(args['az_step'], sd.PRESETS[args['preset']])
    d = branch_decimator(sd, args['grow_w'])(V, F, FUV, views, args['lam'], args['border_w'], args['uv_w'])
    T = V[np.array(F)]
    area = np.linalg.norm(np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]), axis=1).sum() / 2
    drop = args['drop_w'] * area / 4
    log, high = [], 0.0
    while d.heap:
        cost, _, u, v, su, sv, pos, _ = heapq.heappop(d.heap)
        if cost > drop:
            break
        if not (d.valive[u] and d.valive[v]) or su != d.stamp[u] or sv != d.stamp[v]:
            continue
        shared = d.vfaces[u] & d.vfaces[v]
        p = np.array(pos)
        if not shared or d.nfaces - len(shared) < args['min_faces'] or not d.feasible(u, v, p, shared):
            continue
        high = max(high, cost)
        log.append((high, u, v, tuple(pos), len(shared)))
        d.commit_collapse(u, v, p, shared, None)
    log.append((max(high, drop), REMOVE, REMOVE, None, d.nfaces))
    return log


def replayer(sd):
    class Replay(sd.Decimator):
        def push_edge(self, u, v):   # the order is already known
            pass
    return Replay


def replay(job):
    """Repeat the logged collapses, writing the mesh at each stop with all attributes."""
    path, V, F, FUV, log, stops, src_pos, src_uv, src_attr = job
    sd = load_sd(path)
    d = replayer(sd)(V, F, FUV, np.zeros((1, 3)), 0, 0, 0)
    extent = max(np.ptp(src_pos, axis=0).max(), 1e-6)
    span = max(np.ptp(src_uv, axis=0).max(), 1e-6)
    tree = cKDTree(np.c_[src_pos / extent, src_uv / span])
    out, done = [], 0
    for stop in stops:
        for _, u, v, pos, _ in log[done:max(stop, done)]:
            if u == REMOVE:
                d.falive[:] = False
            else:
                d.commit_collapse(u, v, np.array(pos), d.vfaces[u] & d.vfaces[v], None)
        done = max(stop, done)
        verts, faces, fuv = d.extract()
        if not faces:
            out.append(None)
            continue
        faces = np.array(faces)
        corner = np.c_[verts[faces.ravel()], np.array(fuv).reshape(-1, 2)]
        uniq, inv = np.unique(np.round(corner, 6), axis=0, return_inverse=True)
        k = min(3, len(src_pos))
        dist, near = tree.query(np.c_[uniq[:, :3] / extent, uniq[:, 3:] / span], k=k)
        w = 1 / (dist.reshape(-1, k) + 1e-7)
        w /= w.sum(1, keepdims=True)
        attr = (src_attr[near.reshape(-1, k)] * w[:, :, None]).sum(1)
        out.append((uniq[:, :3], uniq[:, 3:], attr, inv.reshape(-1, 3), near.reshape(-1, k)[:, 0]))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('dir')
    ap.add_argument('--workers', type=int, default=10)
    ap.add_argument('--decimate', required=True, help='folder of https://github.com/pjbaron/decimate')
    ap.add_argument('--preset', default='fps')
    ap.add_argument('--az-step', type=float, default=15)
    ap.add_argument('--lam', type=float, default=4)
    ap.add_argument('--border-w', type=float, default=100)
    ap.add_argument('--uv-w', type=float, default=10)
    ap.add_argument('--grow-w', type=float, default=10, help='price of added projected area (0 = off)')
    ap.add_argument('--steps', choices=['even', 'source'], default='even',
                    help='even: wood falls by the same ratio at every tier. source: match the wood counts of the generator')
    ap.add_argument('--min-faces', type=int, default=4, help='fewest faces a branch may collapse to before it is removed whole')
    ap.add_argument('--drop-w', type=float, default=30, help='price of removing a whole branch, per unit of projected area')
    a = ap.parse_args()
    path = os.path.abspath(a.decimate)
    sd = load_sd(path)
    t0 = time.time()
    meta = json.load(open(os.path.join(a.dir, 'source.json')))
    if a.steps == 'even':
        first, last, n = meta['woodTriangles'], meta['tiers'][-1]['wood'], len(meta['tiers'])
        for i, t in enumerate(meta['tiers'], 1):
            t['wood'] = round(first * (last / first) ** (i / n))
    read = lambda n, s: np.fromfile(os.path.join(a.dir, f'wood_{n}.f32'), np.float32).reshape(-1, s).astype(np.float64)
    data = {x['name']: read(x['name'], x['size']) for x in meta['attributes']}
    extra = [x for x in meta['attributes'] if x['name'] not in ('position', 'uv')]
    attr = np.hstack([data[x['name']] for x in extra])
    faces = np.fromfile(os.path.join(a.dir, 'wood_index.u32'), np.uint32).reshape(-1, 3).astype(np.int64)
    pos, uv = data['position'], data['uv']
    # Weld by position to close the tubes. Corner UVs keep the bark seam.
    _, idx, inv = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel()
    W, wf = pos[idx], inv[faces]
    ok = (wf[:, 0] != wf[:, 1]) & (wf[:, 1] != wf[:, 2]) & (wf[:, 0] != wf[:, 2])
    faces, wf = faces[ok], wf[ok]
    r, c = np.r_[wf[:, 0], wf[:, 1]], np.r_[wf[:, 1], wf[:, 2]]
    n, label = connected_components(coo_matrix((np.ones(len(r)), (r, c)), shape=(len(W),) * 2), directed=False)
    fl = label[wf[:, 0]]
    order = np.argsort(fl, kind='stable')
    parts = [p for p in np.split(order, np.cumsum(np.bincount(fl, minlength=n))[:-1]) if len(p)]
    parts.sort(key=len, reverse=True)
    comps = []
    for p in parts:
        wv, li = np.unique(wf[p], return_inverse=True)
        sv = np.unique(faces[p])
        comps.append((W[wv], li.reshape(-1, 3).tolist(), [[tuple(uv[i]) for i in f] for f in faces[p]], pos[sv], uv[sv], attr[sv], sv))
    print(f'{len(faces)} faces, {len(comps)} branches, largest {len(parts[0])}', flush=True)
    opts = dict(az_step=a.az_step, preset=a.preset, lam=a.lam, border_w=a.border_w, uv_w=a.uv_w, drop_w=a.drop_w, min_faces=a.min_faces, grow_w=a.grow_w)
    with ProcessPoolExecutor(a.workers) as pool:
        big = sum(len(c[1]) > 100 for c in comps)
        work = [(path, *c[:3], opts) for c in comps]
        first = pool.map(collapse_all, work[:big])   # largest first, one at a time
        logs = [*first, *pool.map(collapse_all, work[big:], chunksize=32)]
        print(f'collapsed in {time.time() - t0:.0f}s', flush=True)
        costs = np.concatenate([[e[0] for e in l] for l in logs])
        removed = np.concatenate([[e[4] for e in l] for l in logs])
        rank = np.argsort(costs, kind='stable')
        left = len(faces) - np.cumsum(removed[rank])
        floor = int(left[-1])
        stops = []
        for t in meta['tiers']:
            i = np.searchsorted(-left, -t['wood'])
            limit = np.inf if i >= len(rank) else costs[rank[i]]
            stops.append([int(np.searchsorted([e[0] for e in l], limit, side='right')) for l in logs])
        print(f'fewest faces reachable by collapsing: {floor}', flush=True)
        jobs = [(path, *c[:3], l, [s[i] for s in stops], *c[3:6]) for i, (c, l) in enumerate(zip(comps, logs))]
        results = list(pool.map(replay, jobs, chunksize=8))
    done = []
    for ti, t in enumerate(meta['tiers']):
        P, U, A, I, S, base = [], [], [], [], [], 0
        for res, comp in zip(results, comps):
            if res[ti] is None:
                continue
            p, u, at, f, near = res[ti]
            P.append(p); U.append(u); A.append(at); I.append(f + base); S.append(comp[6][near]); base += len(p)
        P, U, A, I = map(np.concatenate, (P, U, A, I))
        out, col = {'position': P, 'uv': U}, 0
        for x in extra:
            out[x['name']] = A[:, col:col + x['size']]; col += x['size']
        out['normal'] /= np.maximum(np.linalg.norm(out['normal'], axis=1, keepdims=True), 1e-9)
        for x in meta['attributes']:
            out[x['name']].astype(np.float32).tofile(os.path.join(a.dir, f"t{t['tier']}_{x['name']}.f32"))
        I.astype(np.uint32).tofile(os.path.join(a.dir, f"t{t['tier']}_index.u32"))
        for x in meta.get('packed', []):
            raw = np.fromfile(os.path.join(a.dir, f"wood_{x['name']}.u32"), np.uint32).reshape(-1, x['size'])
            raw[np.concatenate(S)].tofile(os.path.join(a.dir, f"t{t['tier']}_{x['name']}.u32"))
        done.append(dict(tier=t['tier'], target=t['wood'], faces=len(I), vertices=len(P)))
        print(done[-1], flush=True)
    json.dump(dict(seconds=round(time.time() - t0), floor=floor, tiers=done), open(os.path.join(a.dir, 'wood_tiers.json'), 'w'), indent=1)
    print(f'done in {time.time() - t0:.0f}s')


if __name__ == '__main__':
    main()
