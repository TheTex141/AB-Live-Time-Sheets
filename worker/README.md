# Admin helper: Cloudflare Worker

It also lets **Alex** (the admin named in `js/config.js` → `website.ownerName`) add a new job's client, role and year to **ablive.tech** straight from the **New job** form. It uses the same rules as ablive.tech/admin: a client already on the site (by name or nickname, e.g. "EWC") gets the year and role added to its existing entry, never a duplicate. New clients are added as a name in the Clients grid; write their bio later in ablive.tech/admin.

This lets an admin press **Users → Reset login** to set a new temporary password for someone and email it to them (they then have to choose their own password the next time they sign in), and **Users → Delete** to remove someone completely.

**Updating it:** when `admin-worker.js` changes, open the Worker in Cloudflare → **Edit code**, replace everything with the new file, and press **Deploy**. The settings and secret stay as they are.

A website can't change another person's password itself, so this small Worker does it. It holds a Google service account key that is limited to two things: managing sign-in accounts and editing the database. Before doing anything, it checks that the request comes from a signed-in **admin** of the timesheet site. It runs on Cloudflare's free plan.

It also keeps the **live jobs sheet** up to date (Settings → Live jobs sheet): a Google Sheet listing every job with its client, role, dates, crew, days worked and total time. It's rewritten a few seconds after an admin changes a job or timesheet, and every 10 minutes by a **Cron trigger** (Worker → Settings → Triggers → Cron: `*/10 * * * *`) so crew hours show up too. The sheet must be shared with the service account as **Editor**; the **Create the jobs sheet** button does that for you. The Google Sheets API and Google Drive API must be enabled in the Google Cloud project.

## What it needs

| Setting (Worker → Settings → Variables and Secrets) | Type | Value |
|---|---|---|
| `PROJECT_ID` | Text | `ab-live-timesheets` |
| `ALLOWED_ORIGINS` | Text | `https://timesheets.ablive.tech,https://thetex141.github.io` |
| `SERVICE_ACCOUNT` | **Secret** | The full contents of the service account's JSON key file |
| `GITHUB_TOKEN` | **Secret** | *(for ablive.tech updates)* A fine-grained GitHub token with access to **TheTex141/ABLive-Website** only, permission **Contents: Read and write** |
| `WEBSITE_OWNER` | Text | *(optional)* Alex's Firebase user id. If set, only that account can update ablive.tech; otherwise any admin can |

The service account `timesheets-admin-helper@ab-live-timesheets.iam.gserviceaccount.com` has only these roles:
- **Firebase Authentication Admin**
- **Cloud Datastore User**

## Setup

1. **Key:** In Google Cloud console go to **IAM & Admin → Service accounts → timesheets-admin-helper → Keys → Add key → Create new key → JSON**. A `.json` file downloads.
2. **Worker:** In the Cloudflare dashboard go to **Workers & Pages → Create → Create Worker** and name it `ablive-timesheets-admin`. Deploy it, then **Edit code**, replace everything with `admin-worker.js`, and press **Deploy**.
3. **Settings:** Add the three settings above. For `SERVICE_ACCOUNT`, choose type *Secret* and paste the whole JSON file. Then delete the downloaded key file from your computer.
4. Put the Worker's address (e.g. `https://ablive-timesheets-admin.<you>.workers.dev`) in `js/config.js` → `adminApi`.

## If the key is ever exposed

In Google Cloud console go to **Service accounts → timesheets-admin-helper → Keys**, delete that key, create a new one, and paste the new one into the Worker's `SERVICE_ACCOUNT` secret.
