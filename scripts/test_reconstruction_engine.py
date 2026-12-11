"""Loopback-only TruVue integration test server. Returns an existing PLY."""
import argparse
import json
import re
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--ply", required=True, type=Path)
parser.add_argument("--port", default=8000, type=int)
parser.add_argument("--scenario", choices=["success", "upload-failure", "processing-failure", "photo-mismatch"], default="success")
args = parser.parse_args()

with args.ply.open("rb") as stream:
    header = stream.read(65536).split(b"end_header", 1)
point_count = re.search(rb"(?m)^element vertex (\d+)\r?$", header[0])
if len(header) != 2 or not point_count:
    parser.error("Choose a standard PLY with a vertex count in its header.")

jobs = {}
stages = [
    ("sparse", "Test engine is simulating camera pose estimation."),
    ("dense", "Test engine is simulating dense reconstruction."),
    ("scoring", "Test engine is simulating point scoring."),
]


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body=None, *, file=None):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Upload-Offset")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Type", "application/octet-stream" if file else "application/json")
        self.send_header("Content-Length", str(file.stat().st_size if file else len(data)))
        self.end_headers()
        if file:
            with file.open("rb") as stream:
                while chunk := stream.read(65536):
                    self.wfile.write(chunk)
        elif data:
            self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(204)

    def dispatch(self):
        url = urlsplit(self.path)
        parts = url.path.strip("/").split("/")
        if self.command == "GET" and parts == ["health"]:
            return self.reply(200, {"ok": True, "cudaAvailable": True, "engine": "TruVue local test fixture"})
        if self.headers.get("Authorization") != "Bearer truvue-test":
            return self.reply(401, {"detail": "Invalid test session key."})
        if self.command == "POST" and parts == ["jobs"]:
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            images = payload["images"]
            if not 3 <= len(images) <= 60 or any(image["size"] <= 0 for image in images):
                return self.reply(400, {"detail": "Choose 3–60 nonempty photos."})
            job_id = uuid4().hex
            jobs[job_id] = {"sizes": [image["size"] for image in images], "received": [0] * len(images), "started": None}
            return self.reply(201, {"id": job_id})
        if len(parts) < 2 or parts[0] != "jobs" or parts[1] not in jobs:
            return self.reply(404, {"detail": "Test job not found."})
        job_id = parts[1]
        job = jobs[job_id]
        action = parts[2:]
        if self.command == "PUT" and len(action) == 2 and action[0] == "images":
            index = int(action[1])
            length = int(self.headers["Content-Length"])
            offset = int(parse_qs(url.query)["offset"][0])
            if (not 0 <= index < len(job["sizes"]) or job["started"] is not None
                    or offset != job["received"][index] or not 0 < length <= 8 * 1024**2
                    or offset + length > job["sizes"][index]):
                return self.reply(409, {"detail": "Unexpected test upload chunk or offset."})
            data = self.rfile.read(length)
            if len(data) != length:
                return self.reply(400, {"detail": "Incomplete test upload chunk."})
            # Make the upload stage visible even when local uploads finish quickly.
            time.sleep(0.35)
            if args.scenario == "upload-failure" and any(job["received"]):
                return self.reply(503, {"detail": "Simulated upload failure after the first chunk."})
            job["received"][index] += length
            return self.reply(200, {"uploadedBytes": job["received"][index]})
        if self.command == "DELETE" and not action and job["started"] is None:
            del jobs[job_id]
            return self.reply(200, {"state": "canceled"})
        if self.command == "POST" and action == ["start"]:
            if job["received"] != job["sizes"]:
                return self.reply(409, {"detail": "The test upload is incomplete."})
            if job["started"] is None:
                job["started"] = time.monotonic()
            return self.reply(202, {"state": "queued"})
        if self.command == "GET" and job["started"] is not None:
            step = int((time.monotonic() - job["started"]) // 5)
            failed = args.scenario == "processing-failure" and step >= 2
            if action == ["result"] and step >= len(stages) and not failed and args.scenario != "photo-mismatch":
                return self.reply(200, file=args.ply)
            if not action:
                if args.scenario == "photo-mismatch" and step >= 1:
                    return self.reply(200, {"state": "failed", "stage": "failed",
                                            "detail": "Only 2 images registered."})
                if failed:
                    return self.reply(200, {"state": "failed", "stage": "failed",
                                            "detail": "Simulated dense reconstruction failure."})
                if step < len(stages):
                    stage, detail = stages[step]
                    return self.reply(200, {"state": "running", "stage": stage, "detail": detail})
                count = len(job["sizes"])
                return self.reply(200, {"state": "completed", "stage": "completed",
                                        "pointCount": int(point_count[1]), "registeredImages": count,
                                        "totalImages": count, "scoreType": "saved Meadow test fixture"})
        return self.reply(404, {"detail": "Test endpoint unavailable for this job."})

    def handle_api(self):
        try:
            self.dispatch()
        except (ValueError, KeyError, TypeError):
            self.reply(400, {"detail": "Malformed test request."})

    do_GET = do_POST = do_PUT = do_DELETE = handle_api


with HTTPServer(("127.0.0.1", args.port), Handler) as server:
    print(f"Test engine at http://127.0.0.1:{args.port} | key truvue-test | {args.scenario}", flush=True)
    server.serve_forever()
