#!/usr/bin/env python3
"""
在没有 skopeo / docker 的机器上拉基础镜像。
产出 skopeo dir 格式，供 tools/make-image.sh 第 2 步直接解包：
  <out>/manifest.json     {"config":..., "layers":[{"digest":"sha256:..."}]}
  <out>/<config>.json
  <out>/<sha256>          各层 tar.gz
支持多架构索引（自动挑 amd64），也支持 Bearer 鉴权（Docker Hub 镜像站）。
"""
import json, os, sys, hashlib, urllib.parse, urllib.request, urllib.error

REG = os.environ.get("REGISTRY", "docker.m.daocloud.io")
REPO = os.environ.get("REPO", "library/node")
TAG = os.environ.get("TAG", "22-bookworm-slim")
ARCH = os.environ.get("ARCH", "amd64")
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/imgbuild/base"
ACCEPT = ",".join([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
])


UA = os.environ.get("UA", "docker/24.0.7 go/go1.20.10 git-commit/311b9ff")


def request(url, headers=None):
    h = {"User-Agent": UA}
    h.update(headers or {})
    req = urllib.request.Request(url, headers=h)
    try:
        return urllib.request.urlopen(req, timeout=120)
    except urllib.error.HTTPError as e:
        return e


def get_token(resp):
    """从 401 的 WWW-Authenticate 里取 realm/service/scope，换匿名 token"""
    hdr = resp.headers.get("WWW-Authenticate", "")
    if "Bearer" not in hdr:
        raise SystemExit(f"无法鉴权: {hdr}")
    parts = {}
    for kv in hdr.replace("Bearer ", "").split(","):
        if "=" in kv:
            k, v = kv.split("=", 1)
            parts[k.strip()] = v.strip().strip('"')
    realm = parts.pop("realm")
    # 必须 urlencode：镜像站的 scope 里常带冒号/空格，直接拼会让 http.client 报 InvalidURL
    query = "&".join(f"{k}={urllib.parse.quote(v, safe='/:')}" for k, v in parts.items())
    with request(f"{realm}?{query}") as r:
        if isinstance(r, urllib.error.HTTPError):
            raise SystemExit(f"取 token 失败 {r.code}: {realm}")
        return json.load(r)["token"]


token = None


def api(path):
    """带鉴权的 GET，返回 (json 或 bytes)"""
    global token
    url = f"https://{REG}/v2/{REPO}/{path}"
    headers = {"Accept": ACCEPT}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    resp = request(url, headers)
    if isinstance(resp, urllib.error.HTTPError) and resp.code == 401:
        token = get_token(resp)
        headers["Authorization"] = f"Bearer {token}"
        resp = request(url, headers)
    if isinstance(resp, urllib.error.HTTPError):
        raise SystemExit(f"{resp.code} {url}")
    return resp


def fetch_manifest(ref):
    with api(f"manifests/{ref}") as r:
        return json.load(r), r.headers.get("Content-Type", "")


os.makedirs(OUT, exist_ok=True)
print(f"→ {REG}/{REPO}:{TAG} ({ARCH})")
man, ctype = fetch_manifest(TAG)

# 多架构索引：挑出目标平台
if "manifests" in man:
    pick = None
    for m in man["manifests"]:
        p = m.get("platform") or {}
        if p.get("architecture") == ARCH and p.get("os") == "linux":
            pick = m
            break
    if not pick:
        raise SystemExit(f"索引里没有 {ARCH} 平台")
    print(f"  索引 {len(man['manifests'])} 个平台，选中 {pick['digest'][:19]}…")
    man, ctype = fetch_manifest(pick["digest"])

# 配置
cfg_digest = man["config"]["digest"]
cfg_hex = cfg_digest.split(":")[1]
with api(f"blobs/{cfg_digest}") as r, open(os.path.join(OUT, f"{cfg_hex}.json"), "wb") as f:
    f.write(r.read())

# 各层
layers = []
for layer in man["layers"]:
    digest = layer["digest"]
    hexd = digest.split(":")[1]
    dest = os.path.join(OUT, hexd)
    if not (os.path.exists(dest) and os.path.getsize(dest) == layer["size"]):
        print(f"  下载层 {hexd[:12]}… {layer['size'] / 1e6:.1f}MB")
        with api(f"blobs/{digest}") as r, open(dest + ".part", "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        os.replace(dest + ".part", dest)
    layers.append({"digest": digest, "size": layer["size"]})

json.dump({"config": f"{cfg_hex}.json", "layers": layers},
          open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
print(f"✓ 完成，{len(layers)} 层 → {OUT}")
