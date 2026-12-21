"""一次性绑定脚本：本地跑，为某个角色完成 SSO 登录并把 refresh_token 加密存入仓库。

用法：
    pip install -r requirements.txt
    复制 .env.example 为 .env 并填好
    python -m backend.bind
"""
import json
import os
from urllib.parse import urlencode

from backend import config, crypto, esi

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SECRETS_PATH = os.path.join(ROOT, "secrets", "characters.enc")


def load_characters() -> list:
    if not os.path.exists(SECRETS_PATH):
        return []
    plain = crypto.decrypt(open(SECRETS_PATH, "rb").read(), config.enc_key())
    return json.loads(plain).get("characters", [])


def save_characters(chars: list) -> None:
    os.makedirs(os.path.dirname(SECRETS_PATH), exist_ok=True)
    data = json.dumps({"characters": chars}, ensure_ascii=False)
    with open(SECRETS_PATH, "wb") as f:
        f.write(crypto.encrypt(data.encode("utf-8"), config.enc_key()))


def main() -> None:
    params = {
        "response_type": "code",
        "redirect_uri": config.redirect_uri(),
        "client_id": config.client_id(),
        "scope": " ".join(config.SCOPES),
        "state": "bind",
    }
    url = config.ESI_AUTHORIZE + "?" + urlencode(params)

    print("=" * 60)
    print("第 1 步：在浏览器打开下面的链接，登录要绑定的角色并授权：")
    print()
    print(url)
    print()
    print("第 2 步：授权后会跳转到 callback（可能显示 404 或一个提示页），")
    print("从地址栏复制 code= 后面、&state 之前的那一串，粘贴到下面：")
    code = input("> ").strip()
    if not code:
        print("未输入 code，已退出。")
        return

    tokens = esi.exchange_code(code)
    access = tokens["access_token"]
    info = esi.verify(access)
    cid = info.get("CharacterID")
    name = info.get("CharacterName", "未知角色")
    refresh = tokens["refresh_token"]

    chars = load_characters()
    chars = [c for c in chars if c.get("character_id") != cid]  # 重复绑定则覆盖
    chars.append({"character_id": cid, "name": name, "refresh_token": refresh})
    save_characters(chars)

    print()
    print(f"✅ 已绑定角色：{name} (id={cid})")
    print(f"   当前共 {len(chars)} 个角色。")
    print(f"   refresh_token 已加密写入 secrets/characters.enc")
    print("   提交并推送该文件后，定时任务即可同步此角色钱包。")


if __name__ == "__main__":
    main()
