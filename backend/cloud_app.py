"""Optional single-workspace cloud sync alongside the TruVue engine."""

import json
import os
import re
import uuid
from pathlib import Path

import boto3
import psycopg
from fastapi import Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from psycopg.types.json import Jsonb

from .reconstruction_api import app, require_api_key


def database():
    url = os.environ.get("TRUVUE_DATABASE_URL")
    if not url:
        raise RuntimeError("Cloud database is not configured.")
    return psycopg.connect(url)


def storage():
    names = ("TRUVUE_R2_ENDPOINT", "TRUVUE_R2_ACCESS_KEY_ID",
             "TRUVUE_R2_SECRET_ACCESS_KEY", "TRUVUE_R2_BUCKET")
    values = [os.environ.get(name) for name in names]
    if not all(values):
        raise RuntimeError("Cloud file storage is not configured.")
    endpoint, access, secret, bucket = values
    return boto3.client("s3", endpoint_url=endpoint, aws_access_key_id=access,
                        aws_secret_access_key=secret, region_name="auto"), bucket


def case_id(value):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", value):
        raise HTTPException(400, "Invalid case identifier.")
    return value


@app.get("/cloud/cases", dependencies=[Depends(require_api_key)])
def list_cloud_cases():
    try:
        with database() as connection:
            rows = connection.execute(
                "SELECT id, name, reference, case_date, updated_at FROM truvue.cases ORDER BY updated_at DESC"
            ).fetchall()
        return [{"id": r[0], "name": r[1], "reference": r[2], "date": r[3],
                 "updatedAt": r[4].isoformat()} for r in rows]
    except Exception as error:
        raise HTTPException(503, "Cloud database is unavailable. Check the cloud service setup.") from error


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
        client, bucket = storage()
        archive.file.seek(0)
        client.upload_fileobj(archive.file, bucket, key)
        with database() as connection:
            connection.execute(
                """INSERT INTO truvue.cases (id, name, reference, case_date, metadata, archive_key)
                   VALUES (%s, %s, %s, %s, %s, %s)
                   ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
                     reference = EXCLUDED.reference, case_date = EXCLUDED.case_date,
                     metadata = EXCLUDED.metadata, archive_key = EXCLUDED.archive_key, updated_at = now()""",
                (identifier, name, str(info.get("reference", ""))[:80],
                 str(info.get("date", ""))[:32], Jsonb(info.get("metadata", {})), key),
            )
        return {"id": identifier}
    except Exception as error:
        raise HTTPException(503, "Cloud save failed. Check the database and file storage services.") from error


@app.get("/cloud/cases/{identifier}/archive", dependencies=[Depends(require_api_key)])
def download_cloud_case(identifier: str):
    identifier = case_id(identifier)
    try:
        with database() as connection:
            row = connection.execute("SELECT archive_key FROM truvue.cases WHERE id = %s", (identifier,)).fetchone()
        if not row:
            raise HTTPException(404, "Cloud case not found.")
        client, bucket = storage()
        body = client.get_object(Bucket=bucket, Key=row[0])["Body"]
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(503, "Cloud case could not be downloaded.") from error

    def chunks():
        try:
            yield from body.iter_chunks(chunk_size=1024 * 1024)
        finally:
            body.close()

    return StreamingResponse(chunks(), media_type="application/octet-stream")
