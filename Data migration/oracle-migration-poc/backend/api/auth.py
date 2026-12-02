"""
Authentication API
Simple single-user login for the POC. Credentials are checked server-side and
a signed JWT is returned to the client.

Configure via environment variables (defaults shown):
    AUTH_USERNAME=Admin
    AUTH_PASSWORD=admin@123
    JWT_SECRET=<set a strong random value outside local development>
    JWT_EXPIRE_MINUTES=480
"""

import hmac
import os
from datetime import datetime, timedelta, timezone

import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pydantic import BaseModel

logger = structlog.get_logger(__name__)

router = APIRouter()

JWT_ALGORITHM = "HS256"
_DEV_SECRET = "dev-only-change-me-agentic-ops"

bearer_scheme = HTTPBearer(auto_error=False)


def _username() -> str:
    return os.getenv("AUTH_USERNAME", "Admin")


def _password() -> str:
    return os.getenv("AUTH_PASSWORD", "admin@123")


def _secret() -> str:
    secret = os.getenv("JWT_SECRET")
    if not secret:
        logger.warning("JWT_SECRET not set; using development fallback secret")
        return _DEV_SECRET
    return secret


def _expire_minutes() -> int:
    try:
        return int(os.getenv("JWT_EXPIRE_MINUTES", "480"))
    except ValueError:
        return 480


class LoginRequest(BaseModel):
    username: str
    password: str


class UserInfo(BaseModel):
    username: str
    role: str = "Platform administrator"


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserInfo


def _create_token(username: str) -> str:
    expires = datetime.now(timezone.utc) + timedelta(minutes=_expire_minutes())
    return jwt.encode({"sub": username, "exp": expires}, _secret(), algorithm=JWT_ALGORITHM)


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
) -> UserInfo:
    """Dependency that validates the bearer token and returns the user."""
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if credentials is None:
        raise unauthorized
    try:
        payload = jwt.decode(credentials.credentials, _secret(), algorithms=[JWT_ALGORITHM])
    except JWTError:
        raise unauthorized
    username = payload.get("sub")
    if not username:
        raise unauthorized
    return UserInfo(username=username)


@router.post("/login", response_model=LoginResponse)
async def login(body: LoginRequest):
    """Validate credentials and issue an access token."""
    user_ok = hmac.compare_digest(body.username.encode(), _username().encode())
    pass_ok = hmac.compare_digest(body.password.encode(), _password().encode())
    if not (user_ok and pass_ok):
        logger.info("Failed login attempt", username=body.username)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
        )

    logger.info("User logged in", username=body.username)
    return LoginResponse(
        access_token=_create_token(_username()),
        expires_in=_expire_minutes() * 60,
        user=UserInfo(username=_username()),
    )


@router.get("/me", response_model=UserInfo)
async def me(user: UserInfo = Depends(get_current_user)):
    """Return the currently authenticated user."""
    return user


@router.post("/logout")
async def logout(user: UserInfo = Depends(get_current_user)):
    """Stateless logout: the client discards its token."""
    logger.info("User logged out", username=user.username)
    return {"status": "logged_out"}
