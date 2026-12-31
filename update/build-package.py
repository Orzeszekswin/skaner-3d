#!/usr/bin/env python3
"""Buduje paczke aktualizacyjna Skanera 3D + shell i app do APK.

Uzycie:
  python3 update/build-package.py [--out dist] [--assets-out build-assets]
      [--base-url https://orzeszekswin.github.io/skaner-3d/]

Wynik:
  dist/skaner-v<wersja>.html    lekka paczka na hosting (jeden plik HTML,
                                photo.js+engine.js+update-logic w srodku)
  dist/manifest.json            {version,url,sha256,size,notes} na hosting
  build-assets/index.html       shell startowy APK
  build-assets/app.html         wersja wbudowana APK (ta sama co paczka)
  build-assets/<ciezkie>        OpenCV/WASM/model AI/worker kopiowane
                                z ../app/assets (zostaja tylko w APK,
                                paczka laduje je wzglednie z /assets/)
Zrodlo aplikacji: app/assets/index.html + photo.js + engine.js +
update-logic.js (APP_VERSION w index.html jest zrodlem wersji).
"""
import argparse, hashlib, json, os, re, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ASSETS = os.path.join(ROOT, "app", "assets")
HEAVY_SRC = os.path.join(os.path.dirname(ROOT), "app", "assets")
HEAVY = ["opencv.js", "ort.wasm.min.js", "ort-wasm-simd-threaded.mjs",
         "ort-wasm-simd-threaded.wasm", "u2netp.onnx", "build-worker.js",
         "licenses.txt"]


def read(path):
    return open(path, encoding="utf-8").read()


def build_app():
    html = read(os.path.join(ASSETS, "index.html"))
    for name in ("photo.js", "engine.js", "update-logic.js"):
        code = read(os.path.join(ASSETS, name))
        if name == "update-logic.js":
            code = code.split('if(typeof module!=="undefined"')[0].rstrip()
        tag = '<script src="%s"></script>' % name
        assert tag in html, "brak " + tag
        assert "</script" not in code, name + " zawiera </script"
        html = html.replace(tag, "<script>\n" + code + "\n</script>", 1)
    version = re.search(r'APP_VERSION="([0-9]+\.[0-9]+\.[0-9]+)"', html).group(1)
    assert 'id="status"' in html and "exportSTL" in html and "Skaner 3D" in html
    assert "document.write" not in html, "aplikacja nie moze wstrzykiwac HTML"
    for name in ("photo.js", "engine.js", "update-logic.js"):
        assert 'src="%s"' % name not in html
    # ciezkie assety maja zostac wzgledne (z APK), nie w paczce
    assert 'src="ort.wasm.min.js"' in html and '"opencv.js"' in html
    return html, version


def build_shell(version):
    shell = read(os.path.join(ASSETS, "shell.html"))
    logic = read(os.path.join(ASSETS, "update-logic.js"))
    logic = logic.split('if(typeof module!=="undefined"')[0].rstrip()
    assert "/* __UPDATE_LOGIC__ */" in shell
    shell = shell.replace("/* __UPDATE_LOGIC__ */", logic, 1)
    shell = shell.replace("__BUNDLED_VERSION__", version, 1)
    assert "__UPDATE_LOGIC__" not in shell and "__BUNDLED_VERSION__" not in shell
    assert "document.write" not in shell
    assert 'location.replace(BUNDLED_APP_URL)' in shell
    assert 'allow","camera; microphone"' in shell
    return shell


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(ROOT, "dist"))
    ap.add_argument("--assets-out", default=os.path.join(ROOT, "build-assets"))
    ap.add_argument("--base-url",
                    default="https://orzeszekswin.github.io/skaner-3d/")
    a = ap.parse_args()
    base = a.base_url if a.base_url.endswith("/") else a.base_url + "/"

    app, version = build_app()
    pkg_name = "skaner-v%s.html" % version
    data = app.encode("utf-8")
    manifest = {
        "version": version,
        "url": base + pkg_name,
        "sha256": hashlib.sha256(data).hexdigest(),
        "size": len(data),
        "notes": "Skaner 3D MaD3D %s: aktualizacje w aplikacji z GitHuba." % version,
    }
    os.makedirs(a.out, exist_ok=True)
    os.makedirs(a.assets_out, exist_ok=True)
    open(os.path.join(a.out, pkg_name), "wb").write(data)
    open(os.path.join(a.out, "manifest.json"), "w", encoding="utf-8").write(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    open(os.path.join(a.assets_out, "app.html"), "wb").write(data)
    open(os.path.join(a.assets_out, "index.html"), "w", encoding="utf-8").write(
        build_shell(version))
    for name in HEAVY:
        src = os.path.join(HEAVY_SRC, name)
        assert os.path.isfile(src), "brak ciezkiego assetu " + src
        shutil.copyfile(src, os.path.join(a.assets_out, name))
    print("wersja:", version)
    print("paczka:", pkg_name, len(data), "B")
    print("sha256:", manifest["sha256"])
    print("manifest:", base + "manifest.json", "->", manifest["url"])


if __name__ == "__main__":
    main()
