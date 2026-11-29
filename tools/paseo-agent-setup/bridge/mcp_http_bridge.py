#!/usr/bin/env python3
"""stdio ⇄ 单台固定 HTTP MCP 端点的窄桥接，认证值只在本进程内按名读取。

实现边界（阅读前请先看这里）：
- 只支持 HTTP 请求/响应式 MCP 子集：每行一条 JSON-RPC，POST 到同一个 URL；
  响应按 application/json 或单次 text/event-stream 解析。不实现可流的服务端
  主动推送，也不做 GET 会话保持；长期 SSE 只读到本条响应的上限就结束。
- 端点、header 名、前缀、变量名都由启动参数给出，全部非秘密；变量缺失即退出。
- 不跟随重定向（3xx 直接失败），避免认证头被送往第二台主机。
- 仅回 MCP 协议消息。错误绑定原请求 id；通知（无 id）出错不回包。
  HTTP 错误只回传状态码与类别，成功的 MCP 响应按协议转发。
"""
import argparse
import json
import os
import socket
import sys
import threading
import urllib.error
import urllib.request
from urllib.parse import urlsplit

# 真实的出站标识：默认 Python-urllib UA 会被部分服务（如 Exa）以 403 拒绝。
USER_AGENT = "Paseo-MCP-Bridge/0.3"
# 单条客户端消息与单条上游响应的上限：防止无界读把桥接挂死。
MAX_REQUEST_BYTES = 1024 * 1024
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
REQUEST_TIMEOUT = 60


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def emit(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def respond_error(request_id, code):
    """请求出错绑定原 id；通知（无 id）不产生任何回包。"""
    if request_id is None:
        return
    emit({"jsonrpc": "2.0", "id": request_id,
          "error": {"code": -32000, "message": "bridge:" + code}})


def parse_sse(text):
    messages, data = [], []
    for line in text.splitlines():
        if line.startswith("data:"):
            data.append(line[5:].lstrip(" "))
        elif not line.strip() and data:
            joined = "\n".join(data)
            data = []
            try:
                messages.append(json.loads(joined))
            except ValueError:
                continue
    if data:
        try:
            messages.append(json.loads("\n".join(data)))
        except ValueError:
            # 末尾残块不是完整 JSON：只丢这一帧，前面已解析的完整帧照常返回。
            return messages
    return messages


def read_capped(response):
    chunks, total = [], 0
    while True:
        chunk = response.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_RESPONSE_BYTES:
            raise ValueError("response_too_large")
        chunks.append(chunk)
    return b"".join(chunks)


def relay_stdio(path):
    """Provider-side MCP client transport. Only the Unix socket path is needed."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.connect(path)

        def send_input():
            try:
                while data := os.read(sys.stdin.fileno(), 65536):
                    connection.sendall(data)
                connection.shutdown(socket.SHUT_WR)
            except OSError:
                return

        threading.Thread(target=send_input, daemon=True).start()
        while data := connection.recv(65536):
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()


def main(argv=None):
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--connect")
    mode.add_argument("--url")
    parser.add_argument("--header", default="Authorization")
    parser.add_argument("--prefix", default="Bearer ")
    parser.add_argument("--token-env", default="")
    args = parser.parse_args(argv)
    if args.connect:
        try:
            relay_stdio(args.connect)
        except OSError:
            print("bridge:socket_unavailable", file=sys.stderr)
            return 4
        return 0

    url = args.url
    parsed = urlsplit(url)
    loopback = parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "::1"}
    if not (parsed.scheme == "https" or loopback) or parsed.username or parsed.password:
        emit({"jsonrpc": "2.0", "id": None, "error": {"code": -32000, "message": "bridge:url_not_allowed"}})
        return 2

    # 部分服务（例如 Exa）对默认 Python-urllib UA 直接 403；显式带自己的标识。
    headers = {"Content-Type": "application/json",
               "Accept": "application/json, text/event-stream",
               "User-Agent": USER_AGENT}
    # 初始化前不带协议版本；收到 initialize 响应后再带上服务端回的版本。
    protocol_version = None
    if args.token_env:
        token = os.environ.get(args.token_env, "")
        if not token:
            emit({"jsonrpc": "2.0", "id": None,
                  "error": {"code": -32000, "message": "bridge:token_env_missing:" + args.token_env}})
            return 3
        headers[args.header] = args.prefix + token

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    session = None
    for line in sys.stdin:
        try:
            request_bytes = line.encode("utf-8")
        except UnicodeEncodeError:
            emit({"jsonrpc": "2.0", "id": None, "error": {"code": -32000, "message": "bridge:client_encoding"}})
            continue
        if not line.strip():
            continue
        if len(request_bytes) > MAX_REQUEST_BYTES:
            emit({"jsonrpc": "2.0", "id": None, "error": {"code": -32000, "message": "bridge:request_too_large"}})
            continue
        try:
            message = json.loads(line)
        except ValueError:
            emit({"jsonrpc": "2.0", "id": None, "error": {"code": -32000, "message": "bridge:client_message_not_json"}})
            continue
        request_id = message.get("id") if isinstance(message, dict) else None
        if not isinstance(request_id, (str, int)):
            request_id = None
        outbound = dict(headers)
        if protocol_version:
            outbound["MCP-Protocol-Version"] = protocol_version
        if session:
            outbound["Mcp-Session-Id"] = session
        request = urllib.request.Request(url, data=request_bytes, headers=outbound, method="POST")
        try:
            with opener.open(request, timeout=REQUEST_TIMEOUT) as response:
                session = response.headers.get("Mcp-Session-Id") or session
                kind = (response.headers.get("Content-Type") or "").split(";")[0].strip()
                try:
                    raw = read_capped(response).decode("utf-8", "replace")
                except ValueError:
                    respond_error(request_id, "upstream_response_too_large")
                    continue
        except urllib.error.HTTPError as exc:
            respond_error(request_id, "upstream_http_%d" % exc.code)
            continue
        except (urllib.error.URLError, TimeoutError, OSError):
            respond_error(request_id, "upstream_unreachable")
            continue

        if not raw.strip():
            continue  # 202/无正文：通知型响应，MCP 不需要回包
        if kind == "text/event-stream":
            items = parse_sse(raw)
        else:
            try:
                items = [json.loads(raw)]
            except ValueError:
                respond_error(request_id, "upstream_not_json")
                continue
        for item in items:
            emit(item)
            if isinstance(item, dict) and item.get("id") == request_id \
                    and isinstance(item.get("result"), dict):
                version = item["result"].get("protocolVersion")
                if isinstance(version, str) and version:
                    protocol_version = version
    return 0


if __name__ == "__main__":
    sys.exit(main())
