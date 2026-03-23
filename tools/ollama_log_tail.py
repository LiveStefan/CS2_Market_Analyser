#!/usr/bin/env python3
import argparse
import json
import os
import sys


def main():
    parser = argparse.ArgumentParser(description="Show last Ollama log entry.")
    parser.add_argument(
        "--log",
        default=os.path.join(os.getcwd(), "llm_logs", "ollama.jsonl"),
        help="Path to JSONL log file",
    )
    args = parser.parse_args()

    if not os.path.exists(args.log):
        print(f"Log not found: {args.log}", file=sys.stderr)
        sys.exit(1)

    with open(args.log, "rb") as f:
        try:
            f.seek(-4096, os.SEEK_END)
        except OSError:
            f.seek(0)
        data = f.read().decode("utf-8", errors="replace")

    lines = [line for line in data.splitlines() if line.strip()]
    if not lines:
        print("Log is empty.")
        return

    last = json.loads(lines[-1])
    print("Timestamp:", last.get("timestamp"))
    print("Model:", last.get("model"))
    print("Duration ms:", last.get("duration_ms"))
    print("Prompt:")
    print(last.get("request", {}).get("messages", []))
    print("Response:")
    print(last.get("response", {}).get("message", {}).get("content", ""))


if __name__ == "__main__":
    main()
