"""集中管理配置与常量。所有敏感值都从环境变量读取，绝不硬编码进代码。"""
import os

# ---- ESI / SSO 常量 ----
ESI_LOGIN = "https://login.eveonline.com"
ESI_AUTHORIZE = ESI_LOGIN + "/v2/oauth/authorize"
ESI_TOKEN = ESI_LOGIN + "/v2/oauth/token"
ESI_BASE = "https://esi.evetech.net/latest"
ESI_VERIFY = "https://esi.evetech.net/verify/"

# 角色钱包权限（已核对，你授权的 scope 里已包含）
SCOPES = [
    "esi-wallet.read_character_wallet.v1",
]


def _load_dotenv():
    """从仓库根目录 .env 读取环境变量（仅本地 bind 时用；GitHub Actions 里走 Secrets）。"""
    path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".env"))
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


_load_dotenv()


def _require(name: str) -> str:
    v = os.environ.get(name)
    if not v:
        raise RuntimeError(f"环境变量 {name} 未设置（本地请填写 .env，云端请配置 GitHub Secret）")
    return v


def client_id() -> str:
    return _require("ESI_CLIENT_ID")


def client_secret() -> str:
    return _require("ESI_CLIENT_SECRET")


def enc_key() -> str:
    """用于加/解密仓库内 characters.enc 的口令。"""
    return _require("ESI_ENC_KEY")


def redirect_uri() -> str:
    return os.environ.get("ESI_REDIRECT_URI", "https://evehelp.xyz/callback")


def user_agent() -> str:
    return os.environ.get("ESI_USER_AGENT", "eve-wallet-tracker (evehelp.xyz)")
