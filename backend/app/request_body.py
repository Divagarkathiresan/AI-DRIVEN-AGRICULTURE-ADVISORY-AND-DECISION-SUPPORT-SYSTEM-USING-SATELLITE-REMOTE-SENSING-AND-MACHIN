import json
from math import isfinite
from urllib.parse import unquote_to_bytes

from starlette.responses import JSONResponse


def finite_float(value):
    number = float(value)
    if not isfinite(number):
        raise ValueError
    return number


def check_json(body):
    values = [json.loads(body, parse_float=finite_float, parse_constant=finite_float)]
    while values:
        value = values.pop()
        if isinstance(value, dict):
            values.extend(value)
            values.extend(value.values())
        elif isinstance(value, list):
            values.extend(value)
        elif isinstance(value, str) and "\0" in value:
            raise ValueError


class RequestBodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        headers = dict(scope["headers"])
        path = scope["path"]
        root_path = scope.get("root_path", "")
        if root_path and path.startswith(f"{root_path}/"):
            path = path[len(root_path):]
        if ("\0" in path or b"\0" in unquote_to_bytes(scope["query_string"])
                or any(b"\0" in value for value in headers.values())):
            return await JSONResponse({"detail": "Null characters are not allowed"}, 422)(scope, receive, send)
        if path.rstrip("/") == "/disease/predict" or scope["method"] not in {"POST", "PUT", "PATCH", "DELETE"}:
            return await self.app(scope, receive, send)

        equipment = "/supply-chain/equipment"
        limit_mb = 15 if path == equipment or path.startswith(f"{equipment}/") else 4
        limit = limit_mb * 1024 * 1024
        too_large = JSONResponse({"detail": f"Request body must be no larger than {limit_mb} MB"}, 413)
        try:
            declared_length = int(headers.get(b"content-length", b"0"))
        except ValueError:
            return await JSONResponse({"detail": "Invalid Content-Length"}, 400)(scope, receive, send)
        if declared_length > limit:
            return await too_large(scope, receive, send)

        buffer = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(buffer) + len(chunk) > limit:
                return await too_large(scope, receive, send)
            buffer.extend(chunk)
            if not message.get("more_body"):
                break
        body = bytes(buffer)
        del buffer

        media_type = headers.get(b"content-type", b"application/json").split(b";", 1)[0].strip().lower()
        if body and (media_type == b"application/json" or media_type.endswith(b"+json")):
            try:
                check_json(body)
            except json.JSONDecodeError:
                pass
            except (ValueError, RecursionError):
                return await JSONResponse({"detail": "Invalid number or text in JSON body"}, 422)(scope, receive, send)

        async def replay():
            nonlocal body
            if body is None:
                return await receive()
            message = {"type": "http.request", "body": body, "more_body": False}
            body = None
            return message

        return await self.app(scope, replay, send)
