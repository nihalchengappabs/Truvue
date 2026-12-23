# Account setup

Run `backend/account_schema.sql` in the TruVue Supabase project SQL Editor. Keep `truvue` in Data API exposed schemas and keep the `truvue-cases` bucket private. The new `truvue.user_cases` table is separate from the earlier shared `truvue.cases` table. Existing shared case archives are not moved automatically.

Enable email sign-up in Supabase Authentication. Use Account to sign in or create an account and confirm the email if required. Only the publishable key belongs in the browser.

Signed-in case saves upload automatically after IndexedDB commits. This includes existing local account cases on sign-in, imports, renames, saved captures, results and inspections. Wait for **Saved to cloud** before closing the tab. Guest cases stay local. Failed saves retry on reconnect or next sign-in. Use **Account → Retry sync** for the open case. If the remote copy differs, export a local backup before choosing which version to keep.

On another device, select the case in Account to download it. Single-file archives remain readable. Larger archives are stored in numbered 8 MiB parts and reassembled by the updated client. Allow room for both the previous and replacement archives during upload. Local deletion leaves cloud copies intact. Interrupted uploads may leave unused parts.

The account feature uses Supabase row policies keyed by the authenticated user's ID. A successful sign-in alone does not verify the database configuration. Test with two separate accounts and confirm each account sees only its own cloud cases. The earlier shared workspace cloud feature remains available only while logged out and uses its existing workspace key.
