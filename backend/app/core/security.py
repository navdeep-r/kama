import hashlib
import secrets
from collections import deque
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from time import monotonic
from uuid import UUID

import jwt
from pwdlib import PasswordHash
from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[3] / ".env", extra="ignore"
    )
    jwt_secret: SecretStr = Field(min_length=32)
    web_origin: str = "https://recipient-gizmo-ecology.ngrok-free.dev"
    simulator_deposit_limit: int = Field(default=1_000_000, ge=0)
    nvidia_api_key: SecretStr | None = None
    nvidia_model: str = "nvidia/nemotron-3-ultra-550b-a55b"
    nvidia_timeout_seconds: float = Field(default=25.0, gt=0.0, le=40.0)
    simulator_admin_key: str = "kama-sim-admin-key"
    identifier_hash_salt: str = "kama-sandbox-salt"


settings = Settings()
passwords = PasswordHash.recommended()
dummy_hash = passwords.hash(secrets.token_urlsafe())
ACCESS_SECONDS = 900
SESSION_LIFETIME = timedelta(days=7)


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def access_token(username: str, session_id: UUID) -> str:
    now = datetime.now(UTC)
    return jwt.encode(
        {
            "sub": username,
            "sid": str(session_id),
            "iat": now,
            "exp": now + timedelta(seconds=ACCESS_SECONDS),
            "iss": "kama",
            "aud": "kama-api",
        },
        settings.jwt_secret.get_secret_value(),
        algorithm="HS256",
    )


def decode_access(token: str) -> tuple[str, UUID]:
    claims = jwt.decode(
        token,
        settings.jwt_secret.get_secret_value(),
        algorithms=["HS256"],
        issuer="kama",
        audience="kama-api",
        options={"require": ["exp", "iat", "sub", "sid"]},
    )
    return claims["sub"], UUID(claims["sid"])


@lru_cache(maxsize=4096)
def _attempts(ip: str) -> deque[float]:
    return deque()


def rate_limited(ip: str) -> bool:
    # Single-process development limit for password operations.
    attempts = _attempts(ip)
    now = monotonic()
    while attempts and attempts[0] <= now - 60:
        attempts.popleft()
    if len(attempts) >= 15:
        return True
    attempts.append(now)
    return False
