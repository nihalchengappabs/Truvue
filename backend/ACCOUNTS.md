# Account setup

Run `backend/account_schema.sql` in the TruVue Supabase project SQL Editor. Keep `truvue` in Data API exposed schemas and keep the `truvue-cases` bucket private. The new `truvue.user_cases` table is separate from the earlier shared `truvue.cases` table. Existing shared case archives are not moved automatically.

In Supabase Authentication, enable email sign-up and choose whether email confirmation is required. Copy the project's **publishable** key from the Supabase dashboard. Open the TruVue **Cases** page, enter the publishable key, email and password, and choose **Create account**. If confirmation is enabled, follow the email link before logging in. The project URL is already set in the site code. Never enter a secret or service role key in the site.

After logging in, create a case or open one saved in this browser. Choose **Upload open case** to put the saved version into your cloud account. On another browser or device, log in and choose **Refresh my cases**, then **Download**. Changes to a local case need another upload. The existing storage limit is 50 MB per archive. Logging out switches the browser to its original local case area. Login uses the Supabase Auth client from jsDelivr, so an internet connection is needed for account controls.

The account feature uses Supabase row policies keyed by the authenticated user's ID. A successful sign-in alone does not verify the database configuration. Test with two separate accounts and confirm each account sees only its own cloud cases. The earlier shared workspace cloud feature remains available only while logged out and uses its existing workspace key.
