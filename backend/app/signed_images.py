import jwt
from fastapi import HTTPException

from .auth import JWT_ALGORITHM, _jwt_secret

PRIVATE_IMAGE_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


def image_not_found():
    return HTTPException(404, "Image not found")


def sign_image(audience, issued_at, expires_at, **claims):
    return jwt.encode(
        {"aud": audience, "purpose": audience, "iat": issued_at, "exp": expires_at, **claims},
        _jwt_secret(), algorithm=JWT_ALGORITHM,
    )


def verify_image(token, audience, *required):
    try:
        claims = jwt.decode(
            token, _jwt_secret(), algorithms=[JWT_ALGORITHM], audience=audience,
            options={"require": ["aud", "exp", "purpose", *required]},
        )
    except jwt.PyJWTError as error:
        raise image_not_found() from error
    if claims["purpose"] != audience:
        raise image_not_found()
    return claims
