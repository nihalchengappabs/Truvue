# Cloud cases

TruVue can copy saved cases between browser storage and a shared workspace. Supabase PostgreSQL stores case details and inspection metadata. Supabase Storage stores each complete case archive, including captures, point clouds, meshes and screenshots.

## Prepare the services

1. Create a Supabase project and run `backend/cloud_schema.sql` in its SQL editor.
2. Create a Supabase Storage bucket named `truvue-cases` for the case archives.
3. Configure the following environment variables for the process running TruVue.
   - `TRUVUE_DATABASE_URL` is no longer needed. The backend uses the Supabase Data API for case records.
   - `TRUVUE_SUPABASE_URL` identifies the Supabase project.
   - `TRUVUE_SUPABASE_STORAGE_KEY` is the server's Supabase storage credential.
   - `TRUVUE_SUPABASE_BUCKET` is the bucket name, defaulting to `truvue-cases`.
   - `TRUVUE_API_KEY` is the existing TruVue engine session key.

Keep these values in the server environment. Do not put them in the website files or commit them to Git.

## Run the cloud-enabled service

From the repository root, with the environment configured, run

```powershell
python -m pip install -r backend/requirements-cloud.txt
python -m uvicorn backend.cloud_app:app --host 127.0.0.1 --port 8000
```

This service includes the existing reconstruction API. GPU reconstruction also needs the engine's GPU dependencies and a compatible runtime. The case service itself does not require a GPU.

## Copy a case

1. Open TruVue and select a saved case under **Cases**.
2. Expand **Cloud cases** and enter the service URL and engine session key.
3. Choose **Upload saved case**. Save any current inspection changes locally first.
4. On another device, connect to the same service and choose **Refresh cloud cases**.
5. Select a cloud case to download it to the browser. Open it under **Saved cases**.

The service URL must be reachable from the browser. The example command runs on the current computer. A separate hosted service is needed for other devices to connect. The standard public presentation server does not include cloud case routes.

Cloud uploads replace the current cloud pointer for that case. Each upload stores a new archive in Supabase Storage, so earlier archive objects continue to use storage. The free plan limits each file to 50 MB. Local cases remain available in the browser. This release uses one shared workspace and does not yet provide individual accounts or automatic conflict merging.
