/* ─── AB LIVE Timesheets — site configuration ───────────────────────────────
   1. Firebase: paste the web app config from Firebase console → Project settings → Your apps.
      Leave `firebase` as null to run in DEMO mode (data stays in your browser only).
   2. Google Sheets export: paste an OAuth "Web application" client ID from Google Cloud console
      (same project as Firebase) and enable the Google Sheets API. See README.md.
   None of these values are secret — Firebase security comes from firestore.rules. */
export const CONFIG = {
  firebase: {
    apiKey: 'AIzaSyAm3LLozI5h400tY3beQoiBBUo1wNECef0',
    authDomain: 'ab-live-timesheets.firebaseapp.com',
    projectId: 'ab-live-timesheets',
    storageBucket: 'ab-live-timesheets.firebasestorage.app',
    messagingSenderId: '294851495169',
    appId: '1:294851495169:web:e7a2178abf72c5d103c700',
  },
  // Address of the Cloudflare Worker that lets admins reset someone's login (see worker/README.md). Empty = not set up.
  adminApi: 'https://ablive-timesheets-admin.rexbloch.workers.dev',
  // New jobs created by this person (admin) can add their client, role and year to the ablive.tech website.
  // Needs GITHUB_TOKEN on the admin helper Worker (see worker/README.md). Set ownerName to '' to turn it off.
  website: { ownerName: 'Alex Bloch', workUrl: 'https://ablive.tech/data/work.json' },
  googleClientId: '294851495169-qkg7doge8d94el70umgovefh5k0rb49v.apps.googleusercontent.com',
};
