"""Who visits Pagefellow in the tests: its person, and Ada, a guest; signed in through Cloudflare Access with keys of the tests' own."""

import time

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from pagefellow.signin.cloudflare import AccessConfig, CloudflareAccess

OWNER = "owner@example.com"
ADA = "ada@example.com"
TEAM = "team"
AUD = "aud-tag"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def signed_in(certs: str) -> CloudflareAccess:
    """Pagefellow's sign-in in these tests: Cloudflare Access, with the tests' keys."""
    return CloudflareAccess(OWNER, AccessConfig(TEAM, AUD, certs))


def token(email: str, audience: str = AUD, expires_in: int = 3600, key=KEY) -> str:
    claims = {"email": email, "aud": [audience], "iss": f"https://{TEAM}.cloudflareaccess.com", "exp": int(time.time()) + expires_in}
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "k1"})


def visitor(app, email: str | None) -> TestClient:
    """The sign-in's port, as someone signed in through Access (None: no token at all)."""
    headers = {"Cf-Access-Jwt-Assertion": token(email)} if email else {}
    return TestClient(app.state.front_door, headers=headers)
