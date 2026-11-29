# Admin helper: Cloudflare Worker

This lets an admin press **Users → Reset login** to set a new temporary password for someone and email it to them (they then have to choose their own password the next time they sign in), and **Users → Delete** to remove someone completely.

**Updating it:** when `admin-worker.js` changes, open the Worker in Cloudflare → **Edit code**, replace everything with the new file, and press **Deploy**. The settings and secret stay as they are.

A website can't change another person's password itself, so this small Worker does it. It holds a Google service account key that is limited to two things: managing sign-in accounts and editing the database. Before doing anything, it checks that the request comes from a signed-in **admin** of the timesheet site. It runs on Cloudflare's free plan.

## What it needs

| Setting (Worker → Settings → Variables and Secrets) | Type | Value |
|---|---|---|
| `PROJECT_ID` | Text | `ab-live-timesheets` |
| `ALLOWED_ORIGINS` | Text | `https://timesheets.ablive.tech,https://thetex141.github.io` |
| `SERVICE_ACCOUNT` | **Secret** | The full contents of the service account's JSON key file |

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
