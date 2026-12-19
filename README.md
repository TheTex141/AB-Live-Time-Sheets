# AB LIVE · Timesheets

> 🌐 **ablive.tech/software/timesheets** · [Product page](https://ablive.tech/software/timesheets/) · part of [AB LIVE Software](https://ablive.tech/software/) by [Alex Bloch](https://ablive.tech/)

A multi-user timesheet, overtime and invoicing site in the AB Live style. It's a static site for **GitHub Pages**, and **Firebase** (free Spark plan) stores the logins and data. Nothing needs a server, and Firebase's free tier doesn't go to sleep when nobody is using it, so the site is always available.

- **Admins** create jobs and add crew to them. They enter or adjust days, times, rates and overtime rules, and record payments.
- **Crew** sign in and see only their own jobs and timesheets. They can generate their own invoices. On any booking, an admin can let that person log their own start and finish times.
- The **calculations** match the Dreamhack tracker:
  - Hours are finish minus start, and a finish after midnight still counts.
  - Each type of day has its own rate. Travel and Dark days default to half the day rate.
  - Overtime starts after 10 hours, with every started hour counting. The first 2 OT hours are paid at 1.5× (day rate ÷ 10) and every hour after that at 2×.
  - Totals are shown in the job currency and converted to GBP at the **live exchange rate**, or at a rate you lock.
  - Every rule can be changed per booking.
- **Import times** brings in days and times from a spreadsheet, for when someone started a timesheet elsewhere. It's on each timesheet, for admins and for crew allowed to log their own times. It's also on each job page, where it fills several people's timesheets at once from one sheet with a name column, or applies the same days to everyone. It reads .xlsx and .csv files; for a Google Sheet, use File → Download → .xlsx. It finds the header row and columns (date, start/call, finish/wrap, type, notes, crew) automatically, including your own tracker layout, and shows a preview before anything is saved. You can update matching dates or replace all days.
- The **Invoices** page lists every invoice created, with search and status filters (unpaid, overdue, part paid, paid). From there you can re-open an invoice as a PDF or Google Sheet, or **delete** one you don't need. Deleting an invoice puts its overtime and expenses back to "not invoiced", and if it was your most recent invoice its number is used again for the next one. You can't delete an invoice that has a payment recorded against it; remove the payment first.
- The **hours report** is a clean A4 PDF in the AB Live style to send with an invoice as proof of hours. It shows days, start and finish times, hours, overtime, weekly subtotals and totals. You can choose a date range, and whether to include pay amounts and day notes. Open a timesheet, click **Hours report (PDF)**, then **Print / Save as PDF**.
- **Logos:** under **My profile & invoicing → Logo**, either upload an image or paste a public image link. The logo appears on your invoices and hours reports. An uploaded logo shows on PDFs only. Google Sheets can only show a logo from a public link, for example a file in this repo such as `https://thetex141.github.io/AB-Live-Time-Sheets/assets/logo.png`.
- The **Google Sheets export** creates a real Google Sheet with the same four tabs, colours, Oswald font, merges and live formulas as the tracker: *Main Time Sheet · Final Result Pre OT · OT Calc · FINAL MATH*.
- The **invoice generator** uses the EFG invoice layout. It opens a print-ready page (Save as PDF), and it can also create the invoice as a Google Sheet. The invoice number goes up automatically, and overtime included in an invoice is ticked off as invoiced.

## Try it now (demo mode)

With `js/config.js` left as it is, the site runs in **demo mode**. Everything is stored in your browser only, and it comes with a sample job.

```
cd AB-Live-Time-Sheets
python3 -m http.server 8080      # or any static server
# open http://localhost:8080
```

Sign in as `admin@demo.local`, `crew@demo.local` or `solo@demo.local` (an Individual), password `demo1234`.

## Go live: about 20 minutes, one time only

### 1. Put it on GitHub Pages
1. The code lives in `TheTex141/AB-Live-Time-Sheets`.
2. In the repo, open **Settings → Pages**. Set Source to **Deploy from a branch**, Branch to `main`, and folder to `/ (root)`.
3. The site is at **https://timesheets.ablive.tech**, set up as a custom domain with a GoDaddy CNAME record `timesheets` → `thetex141.github.io`. The old `thetex141.github.io/AB-Live-Time-Sheets/` link redirects there.

> GitHub Pages on a **private** repo needs a paid GitHub plan. A public repo is fine: no data or bank details live in the repo, only the code. Your data stays in Firebase behind the security rules.

### 2. Create the Firebase project (free)
1. Go to <https://console.firebase.google.com> → **Add project**. You can turn Analytics off.
2. Open **Build → Authentication → Get started** and enable **Email/Password**.
3. Under **Authentication → Settings → Authorized domains**, add `thetex141.github.io`.
4. Open **Build → Firestore Database → Create database**, choose **production mode**, and pick a location near you (e.g. `europe-west2` London).
5. Under **Firestore → Rules**, delete what's there, paste in the whole of `firestore.rules`, and press **Publish**.
6. Go to **Project settings (⚙) → Your apps → Web (</>)** and register an app. Copy the `firebaseConfig` object.
7. Paste it into `js/config.js` in place of `firebase: null`:
   ```js
   firebase: {
     apiKey: '…', authDomain: '…', projectId: '…', storageBucket: '…', messagingSenderId: '…', appId: '…',
   },
   ```
8. Commit and push. Open the site, and the first screen asks you to **create the admin account**. Only the very first person can do this.

### 3. Turn on Google Sheets export
1. Go to <https://console.cloud.google.com> and select the **same project** Firebase created. It has the same name.
2. Under **APIs & Services → Library**, enable the **Google Sheets API**.
3. Under **APIs & Services → OAuth consent screen**, choose External, fill in the app name and your email, and save. Then press **Publish app**. The only permission the site asks for is `drive.file`, which lets it see just the files it creates, so Google doesn't need to review the app.
4. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**.
   Under **Authorized JavaScript origins**, add `https://thetex141.github.io`, plus `http://localhost:8080` if you test locally.
5. Copy the client ID into `js/config.js` → `googleClientId`, then commit and push.

When someone clicks **Export to Google Sheets**, Google asks them once to allow access. The sheet is created in that person's own Drive.

### 4. Add your crew
Go to **Users → + New user**. Enter their name and email, choose a **username** (one is suggested from their name) and a **temporary password** (or press Generate). After you create the user, a ready-written email opens in Gmail or your mail app with the website link, their username and temporary password, and you press Send. The temporary password isn't stored anywhere. People can sign in with their username or their email. The first time they sign in they must choose their own password, at least 8 characters, before they can do anything else; until then the Users page shows them as *Not signed in yet*. To remove someone, **Disable** stops them signing in but keeps everything and can be undone. **Delete** removes their login, profile and username for good, plus an Individual's private jobs; you choose whether their timesheets on shared jobs are kept (under their name) or deleted too. Admins can't be deleted until their role is changed, and you can't delete yourself. Delete also uses the admin helper. If someone loses their password, use **Reset login** to set a new temporary password and email it to them the same way. That needs the small admin helper described in `worker/README.md`; until it's set up, Reset login emails Firebase's own reset link instead. Next, open a job, click **+ Add crew**, and choose them. You can start their days from the job dates or copy the days and times from someone already on the job.

**Account types.** *Crew* work on the jobs you give them and see only their own timesheets. *Admins* see and run every shared job. *Individuals* are solo freelancers: they create their own jobs, set their own day rate, fill in their own days, keep their own clients and make their own invoices and hours reports. Their jobs are stored in a private area of the database (`solo/{their id}/…`) that the security rules let only them open, so admins never see them on the Jobs page and can't read them in the app. Admins can still create, disable or reset the login of an Individual from the Users page. Changing someone between Crew and Individual doesn't move timesheets they already have. (Anyone with owner access to the Firebase project can still browse all data in the Firebase console.)

Each person should fill in **My profile & invoicing** with their FROM address, phone, invoice prefix and next number, logo URL, and the payment details box. These details go on their invoices, and only that person and admins can read them.

## Day rate or hourly rate

Each timesheet is paid either by the **day** or by the **hour** (Rates & rules → Pay → *Day rate / Hourly rate*; also chosen with *per day / per hour* when adding crew or, for Individuals, creating a job).
- **Hourly:** each day pays its hours × the hourly rate for that type of day (Travel and Dark default to half; change them in *Hourly rate per type of day*). Paid hours can be exact or rounded up to the ¼ hour, ½ hour or started hour. The timesheet shows the working under each day's pay (e.g. `8.5 h × £40.00`), invoices note the hours and rate, and the Google Sheet export uses matching formulas.
- **Overtime** works in both modes and can be switched off (*Pay overtime*). In hourly mode with overtime on, hours up to the threshold (10 by default) are paid at the hourly rate and the rest as OT at 1.5× then 2× the hourly rate. With it off, every hour is paid at the hourly rate.
- Days with no start/finish pay nothing in hourly mode.

## Phone app (iPhone and Android)

The site installs as an app. On a phone, open https://timesheets.ablive.tech and sign in:
- **iPhone / iPad:** in Safari tap **Share → Add to Home Screen**.
- **Android:** tap **Install** on the banner on the Today screen, or Chrome's menu **→ Install app / Add to Home screen**.

It opens full-screen on the **Today** screen: a big **Clock in / Clock out** button with a running timer, today's and this week's hours (with a bar chart and the 10-hour overtime line), what you've earned on the current job, what's unpaid, your jobs and recent shifts. A tab bar along the bottom gives Today, Jobs, Invoices and More. Clocking in writes the start time on today's row of your timesheet (adding the row if needed); clocking out writes the finish time. Overnight shifts are fine. The timer always follows the start time saved on the timesheet, so if a start time is corrected after clocking in, the timer moves with it. A start time entered on today's row without pressing the button counts as clocking in: once that time arrives, Today shows *Clocked in* with the timer running and a Clock out button (a later start shows *Starts at …* and switches over by itself). Today also checks for changes made elsewhere every 30 seconds. Crew can only clock in on jobs where the admin has ticked *Crew can log their own times*. Updates arrive automatically: the app always fetches the latest version when online (`sw.js`), and keeps a copy so it still opens without signal.

## How the pieces fit

| File | What it does |
|---|---|
| `index.html`, `css/app.css` | Page shell and the AB Live look: near-black canvas with blue glow, red LIVE tag, Barlow Condensed, mono figures |
| `js/app.js` | All screens: jobs, job, timesheet tabs, users, clients, settings, profile |
| `js/calc.js` | Hours, day rates, overtime tiers, totals and weeks. Pure functions |
| `js/fx.js` | Live exchange rates (ECB via Frankfurter, open.er-api.com as backup), cached for an hour |
| `js/sheets.js` | Builds the Google Sheets requests for the tracker and invoice layouts, and signs in to Google |
| `js/importer.js` | Spreadsheet import: built-in .xlsx and .csv reader, column detection, date and time parsing |
| `js/report.js` | The printable hours report |
| `js/invoice.js` | Invoice draft, stored invoice record, and the printable invoice page |
| `js/store-firebase.js` / `js/store-local.js` | Data layer: Firebase for the live site, localStorage for demo mode |
| `worker/` | Cloudflare Worker that lets admins reset logins; see `worker/README.md` |
| `firestore.rules` | Who can read and write what. **This is the real security**, so keep it published |
| `js/config.js` | Your Firebase config and Google client ID. These aren't secrets |

**Permissions in short:**
- Admins can read and write everything.
- Crew can read their own bookings and the jobs they're on, and their own profile.
- Crew can save invoices on their own bookings.
- Crew can change days only when an admin has ticked "Let them log their own times".
- Bank details sit in each user's profile, where only that user and admins can read them.

## Notes
- **Exchange rates are live.** Every timesheet converts using today's rate from the European Central Bank, via the free Frankfurter service. If that can't be reached, it uses open.er-api.com instead. No API key is needed, and rates are cached for an hour. The admin home and *My jobs* also show totals converted to your home currency at today's rates.
  On any timesheet, under **Rates & rules → Currency**, you can press **Lock today's rate** to fix the rate, for example once the client has paid. You can also untick live and type a rate by hand. If both rate services are unreachable, the app falls back to the fixed rate and labels it *Offline*.
  In the exported Google Sheet, live bookings use a `GOOGLEFINANCE("CURRENCY:EURGBP")` formula, with today's rate as a fallback. Locked bookings write the fixed rate instead.
  The original tracker's FINAL MATH tab used the USD→GBP rate by mistake. This version uses the right pair.
- **OT rounding** defaults to "every started hour", like the sheet (12:46 worked = 3 OT hours). You can change it per booking to half hour, quarter hour, nearest hour, exact, or whole hours only. Any day can also be overridden by hand.
- To **remove a login completely**, use Firebase console → Authentication. **Disable** in the app blocks sign-in but keeps the timesheets.
- The **Firebase free tier** allows 50k reads and 20k writes a day, which is far more than a crew of dozens will use.
