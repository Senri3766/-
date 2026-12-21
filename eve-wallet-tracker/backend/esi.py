"""ESI / SSO 的 HTTP 封装：OAuth 换码、token 刷新、钱包余额与流水拉取。"""
import base64

import requests

from backend import config


def _basic_headers():
    creds = base64.b64encode(f"{config.client_id()}:{config.client_secret()}".encode()).decode()
    return {"Authorization": f"Basic {creds}", "User-Agent": config.user_agent()}


def _bearer(access_token):
    return {"Authorization": f"Bearer {access_token}", "User-Agent": config.user_agent()}


def exchange_code(code: str) -> dict:
    """用授权码换取 access_token + refresh_token（绑定角色时一次性使用）。"""
    r = requests.post(
        config.ESI_TOKEN,
        data={"grant_type": "authorization_code", "code": code},
        headers=_basic_headers(),
    )
    r.raise_for_status()
    return r.json()


def refresh_token(refresh_token: str) -> dict:
    """刷新 access_token。注意：返回的是全新的 refresh_token，调用方必须保存返回的新值。"""
    r = requests.post(
        config.ESI_TOKEN,
        data={"grant_type": "refresh_token", "refresh_token": refresh_token},
        headers=_basic_headers(),
    )
    r.raise_for_status()
    return r.json()


def verify(access_token: str) -> dict:
    """用 token 换取角色身份（CharacterID / CharacterName）。"""
    r = requests.get(config.ESI_VERIFY, headers=_bearer(access_token))
    r.raise_for_status()
    return r.json()


def get_balance(access_token: str, character_id: int) -> int:
    """角色钱包余额（单值）。"""
    r = requests.get(f"{config.ESI_BASE}/characters/{character_id}/wallet/", headers=_bearer(access_token))
    r.raise_for_status()
    return r.json()


def get_journal_since(access_token: str, character_id: int, since_iso: str) -> list:
    """拉取自 since_iso（UTC，形如 2026-12-21T00:00:00Z）以来的钱包流水。

    journal 按时间升序分页返回（第 1 页最旧），最新的在最后一页。
    因此从最后一页往前翻，一旦某页最新一条早于 since 即停止，避免全量拉取。
    """
    collected = []
    r = requests.get(
        f"{config.ESI_BASE}/characters/{character_id}/wallet/journal/",
        params={"page": 1},
        headers=_bearer(access_token),
    )
    r.raise_for_status()
    total = int(r.headers.get("X-Pages", "1"))

    for p in range(total, 0, -1):
        r = requests.get(
            f"{config.ESI_BASE}/characters/{character_id}/wallet/journal/",
            params={"page": p},
            headers=_bearer(access_token),
        )
        r.raise_for_status()
        page = r.json()
        if not page:
            continue
        if page[-1].get("date", "") < since_iso:
            break
        for e in page:
            if e.get("date", "") >= since_iso:
                collected.append(e)
    return collected
