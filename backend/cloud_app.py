"""Optional single-workspace cloud sync alongside the TruVue engine."""

import json
import os
import re
import uuid
from datetime import datetime, timezone

from supabase import create_client
from fastapi import Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from .reconstruction_api import app, require_api_key


def supabase_client():
    url = os.environ.get("TRUVUE_SUPABASE_URL")
    key = os.environ.get("TRUVUE_SUPABASE_STORAGE_KEY")
    if not url or not key:
        missing = "TRUVUE_SUPABASE_URL" if not url else "TRUVUE_SUPABASE_STORAGE_KEY"
        raise HTTPException(503, f"Set {missing} in the terminal that starts TruVue, then restart the backend.")
    return create_client(url, key)


def database():
    return supabase_client().schema("truvue").table("cases")


def storage():
    bucket = os.environ.get("TRUVUE_SUPABASE_BUCKET", "truvue-cases")
    return supabase_client().storage.from_(bucket)


def case_id(value):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", value):
        raise HTTPException(400, "Invalid case identifier.")
    return value


@app.get("/cloud/cases", dependencies=[Depends(require_api_key)])
def list_cloud_cases():
    try:
        rows = database().select("id,name,reference,case_date,updated_at").order("updated_at", desc=True).execute().data
        return [{"id": r["id"], "name": r["name"], "reference": r["reference"], "date": r["case_date"],
                 "updatedAt": r["updated_at"]} for r in rows]
    except HTTPException:
        raise
    except Exception as error:
        detail = {
            "PGRST106": "Supabase does not expose the truvue schema. Check Data API settings for this project.",
            "42501": "Supabase denied access to truvue.cases. Check the backend key and the table grants.",
            "PGRST205": "Supabase could not find truvue.cases in its Data API schema cache.",
        }.get(str(getattr(error, "code", "")), f"Cloud case list failed ({type(error).__name__}). Check the backend's Supabase connection.")
        raise HTTPException(503, detail) from error


@app.put("/cloud/cases/{identifier}", dependencies=[Depends(require_api_key)])
def save_cloud_case(identifier: str, archive: UploadFile = File(...), details: str = Form(...)):
    identifier = case_id(identifier)
    try:
        info = json.loads(details)
        name = str(info["name"])[:120].strip()
        if not name:
            raise ValueError("Missing name")
    except (ValueError, KeyError, TypeError) as error:
        raise HTTPException(400, "Invalid case details.") from error
    key = f"cases/{identifier}/{uuid.uuid4()}.truvuecase"
    try:
        archive.file.seek(0)
        data = archive.file.read(50_000_001)
        if len(data) > 50_000_000:
            raise HTTPException(413, "Case archive exceeds the 50 MB storage limit.")
        storage().upload(key, data, file_options={"content-type": "application/octet-stream"})
        database().upsert({"id": identifier, "name": name, "reference": str(info.get("reference", ""))[:80],
                           "case_date": str(info.get("date", ""))[:32], "metadata": info.get("metadata", {}),
                           "archive_key": key, "updated_at": datetime.now(timezone.utc).isoformat()}).execute()
        return {"id": identifier}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(503, "Cloud save failed. Check the database and file storage services.") from error


@app.get("/cloud/cases/{identifier}/archive", dependencies=[Depends(require_api_key)])
def download_cloud_case(identifier: str):
    identifier = case_id(identifier)
    try:
        rows = database().select("archive_key").eq("id", identifier).limit(1).execute().data
        if not rows:
            raise HTTPException(404, "Cloud case not found.")
        body = storage().download(rows[0]["archive_key"])
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(503, "Cloud case could not be downloaded.") from error

    return Response(content=body, media_type="application/octet-stream")
