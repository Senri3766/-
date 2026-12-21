"""用 Fernet(AES) 对称加密，把各角色 refresh_token 加密后存进仓库。

密钥由口令（ESI_ENC_KEY）经 PBKDF2 派生。这样公开仓库也不会泄露 token，
且定时任务刷新后可以把轮换出的新 refresh_token 写回仓库（GitHub Secret 做不到写回）。
"""
import base64

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

_SALT = b"eve-wallet-tracker-v1"
_ITERATIONS = 390_000


def _fernet(passphrase: str) -> Fernet:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=_SALT, iterations=_ITERATIONS)
    key = base64.urlsafe_b64encode(kdf.derive(passphrase.encode("utf-8")))
    return Fernet(key)


def encrypt(data: bytes, passphrase: str) -> bytes:
    return _fernet(passphrase).encrypt(data)


def decrypt(token: bytes, passphrase: str) -> bytes:
    return _fernet(passphrase).decrypt(token)
