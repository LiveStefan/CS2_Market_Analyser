#!/usr/bin/env python3
import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.request


def main():
    parser = argparse.ArgumentParser(description="Send a chat to Ollama and log it.")
    parser.add_argument("--model", required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--system", default=None)
    parser.add_argument(
        "--log",
        default=os.path.join(os.getcwd(), "llm_logs", "ollama.jsonl"),
        help="Path to JSONL log file",
    )
    parser.add_argument("--timeout", type=float, default=600.0)
    args = parser.parse_args()

    messages = []
    if args.system:
        messages.append({"role": "system", "content": args.system})
    messages.append({"role": "user", "content": args.prompt})

    payload = {
        "model": args.model,
        "messages": messages,
        "stream": False,
    }

    start = time.time()
    response_data = None
    error = None

    try:
        req = urllib.request.Request(
            "http://127.0.0.1:11434/api/chat",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=args.timeout) as resp:
            raw = resp.read().decode("utf-8")
            response_data = json.loads(raw)
    except Exception as exc:
        error = str(exc)

    duration_ms = int((time.time() - start) * 1000)
    log_entry = {
        "timestamp": dt.datetime.utcnow().isoformat() + "Z",
        "model": args.model,
        "request": payload,
        "response": response_data,
        "error": error,
        "duration_ms": duration_ms,
    }

    os.makedirs(os.path.dirname(args.log), exist_ok=True)
    with open(args.log, "a", encoding="utf-8") as f:
        f.write(json.dumps(log_entry, ensure_ascii=False) + "\n")

    if error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)

    content = response_data.get("message", {}).get("content", "")
    print(content)


if __name__ == "__main__":
    main()
