"""HTTPS sink for a separately hosted MQTT bridge. Does not own the retry queue.

Call submit_position(packet) from the bridge's existing persistent queue consumer.
Remove/acknowledge a queued sample only after this function returns successfully.
No dependencies beyond Python 3's standard library; no credentials are printed.
"""
import json
import os
import sys
from urllib.parse import urlparse
from urllib.request import Request, urlopen


def submit_position(packet: dict) -> dict:
    endpoint = os.environ["LMS_POSITION_ENDPOINT"]
    credential = os.environ["LMS_GATEWAY_TOKEN"]
    if urlparse(endpoint).scheme != "https":
        raise ValueError("The cloud ingestion endpoint must use HTTPS.")
    request = Request(endpoint, data=json.dumps(packet, allow_nan=False).encode("utf-8"),
                      headers={"Authorization": "Bearer " + credential,
                               "Content-Type": "application/json"}, method="POST")
    # The default context verifies both the server certificate and hostname.
    with urlopen(request, timeout=15) as response:
        result = json.load(response)
    if result.get("accepted") is not True:
        raise RuntimeError("Cloud ingestion did not acknowledge the sample.")
    return result


if __name__ == "__main__":
    try:
        result = submit_position(json.load(sys.stdin))
        print(json.dumps({"accepted": True, "duplicate": result.get("duplicate", False)}))
    except Exception:
        print("Position not acknowledged; retain it in the persistent queue.", file=sys.stderr)
        sys.exit(1)
