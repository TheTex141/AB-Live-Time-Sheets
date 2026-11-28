/* ─── AB LIVE Timesheets — site configuration ───────────────────────────────
   1. Firebase: paste the web app config from Firebase console → Project settings → Your apps.
      Leave `firebase` as null to run in DEMO mode (data stays in your browser only).
   2. Google Sheets export: paste an OAuth "Web application" client ID from Google Cloud console
      (same project as Firebase) and enable the Google Sheets API. See README.md.
   None of these values are secret — Firebase security comes from firestore.rules. */
export const CONFIG = {
  firebase: null,
  // firebase: {
  //   apiKey: '…',
  //   authDomain: 'your-project.firebaseapp.com',
  //   projectId: 'your-project',
  //   storageBucket: 'your-project.appspot.com',
  //   messagingSenderId: '…',
  //   appId: '…',
  // },
  googleClientId: '', // e.g. '1234567890-abc123.apps.googleusercontent.com'
};
