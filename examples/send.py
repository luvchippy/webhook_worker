# Python 发送端示例（站点后端 / 脚本）
# 用法：WEBHOOK_URL=... WEBHOOK_SECRET=... python examples/send.py
import base64
import hashlib
import hmac
import json
import os
import time
import uuid

import requests


class WebhookSender:
    def __init__(self, url, secret):
        self.url = url
        self.secret = secret

    def send(self, user_id, content, content_type="text/markdown", attachments=None, **extra):
        body = json.dumps({
            "userId": user_id,
            "content": content,
            "contentType": content_type,
            "attachments": attachments or [],
            **extra,
        }, ensure_ascii=False)
        ts = str(int(time.time()))
        sig = "sha256=" + hmac.new(self.secret.encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()
        resp = requests.post(self.url, data=body.encode(), headers={
            "Content-Type": "application/json",
            "X-Webhook-Timestamp": ts,
            "X-Webhook-Signature": sig,
            "X-Delivery-Id": str(uuid.uuid4()),
        }, timeout=10)
        resp.raise_for_status()
        return resp.json()


if __name__ == "__main__":
    sender = WebhookSender(os.environ["WEBHOOK_URL"], os.environ["WEBHOOK_SECRET"])
    print(sender.send(
        "user-123",
        "**你好**，这是一条来自 Python 的测试消息",
        attachments=[{
            "filename": "hello.txt",
            "contentType": "text/plain",
            "base64": base64.b64encode(b"hello from python").decode(),
        }],
    ))
