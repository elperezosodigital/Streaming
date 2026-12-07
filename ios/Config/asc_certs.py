#!/usr/bin/env python3
"""Evita que la cuenta de Apple se llene de certificados de desarrollo.

Cada corrida de GitHub es una máquina nueva: al archivar con firma automática, Xcode crea un
certificado "Apple Development" nuevo (Apple permite pocos). Este script anota los certificados
que había antes de archivar y, al final, revoca solo los de desarrollo creados durante la corrida.

  python3 asc_certs.py antes  archivo.json
  python3 asc_certs.py limpiar archivo.json

Usa la misma clave de App Store Connect (variables KEY_ID, ISSUER_ID y KEY_PATH).
"""
import json, os, sys, time, urllib.request

import jwt  # pyjwt[crypto]

API = "https://api.appstoreconnect.apple.com/v1"
DEV_TYPES = {"DEVELOPMENT", "IOS_DEVELOPMENT"}


def token():
    key = open(os.environ["KEY_PATH"]).read()
    now = int(time.time())
    return jwt.encode({"iss": os.environ["ISSUER_ID"], "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"},
                      key, algorithm="ES256", headers={"kid": os.environ["KEY_ID"], "typ": "JWT"})


def call(method, path):
    req = urllib.request.Request(API + path, method=method, headers={"Authorization": "Bearer " + token()})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
        return json.loads(body) if body else None


def certs():
    out, path = [], "/certificates?limit=200&fields[certificates]=certificateType,name,displayName"
    while path:
        r = call("GET", path)
        out += r["data"]
        nxt = r.get("links", {}).get("next")
        path = nxt.replace(API, "") if nxt else None
    return out


def main():
    cmd, file = sys.argv[1], sys.argv[2]
    if cmd == "antes":
        ids = [c["id"] for c in certs()]
        json.dump(ids, open(file, "w"))
        print(f"Certificados antes de archivar: {len(ids)}")
        return
    before = set(json.load(open(file)))
    for c in certs():
        a = c["attributes"]
        if c["id"] in before or a.get("certificateType") not in DEV_TYPES:
            continue
        print(f"Revocando el certificado de desarrollo que creó esta corrida: {a.get('name')} ({c['id']})")
        call("DELETE", f"/certificates/{c['id']}")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # nunca hace fallar la subida por esto
        print(f"::warning::No se pudieron revisar los certificados: {e}")
