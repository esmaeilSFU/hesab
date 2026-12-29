# Hesab

A calm, iOS-style weekly budget web app. Install it on a phone from the browser (Safari: Share → Add to Home Screen) and it opens full-screen like a native app and works offline.

**Insights:** what's left this week, spending pace, categories with overspending carried into the next week, a monthly report (income, bills, investing, what's left), and yearly cash flow.
**Activity:** search and filters (Spending / Bills / Invest / Income); tap any entry to edit or delete it.
**Lists:** shopping lists with sections; paste a list from a message and every line becomes an item.
**Add:** keypad, category grid, date and note.
**Settings:** budget setup (spending, bills, investing, income), where the data lives, backup and restore, CSV import and export, privacy, and install help.

The math matches the original spreadsheet: ISO weeks (Monday to Sunday), overspending carried into the next week, and savings counted only for weeks with entries. See `engine.js`.

## Where the data lives

- **On this device (default):** free and private. No account or server. Use **Backup & import → Save full backup** to move to a new phone, then **Restore from a backup** there.
- **Google Sheet:** sign in with Google and pick or create a sheet. The app uses the `drive.file` scope, so it can only open sheets the user picks or that Hesab created.
- **Sharing:** people share a budget through their Hesab accounts. The owner enters an email address; whoever is signed in with it sees the invitation in the app. No email or link is sent, and changes appear live for everyone. The access rules are in `supabase/schema.sql`, tested by `tests/sharing.test.js`.
- **Hesab account (optional):** sign up with email and password or Google; a profile page with name, password, sign out on all devices and account deletion. Runs on Supabase and turns on once `config.js` is filled in; see [supabase/SETUP.md](supabase/SETUP.md). The budget itself is not stored in the account yet.
- **Apps Script (advanced):** Settings → Data & sync → *Advanced: connect with an Apps Script link*. Open the sheet → Extensions → Apps Script, paste `Code.gs`, run `setupToken`, then deploy as a Web app (*Execute as*: Me, *Who has access*: Anyone) and paste the `/exec` URL and the token into Hesab. Every request needs the token.

## Project layout

There is no build step: the files in the root are served as they are.

| File | What it does |
| --- | --- |
| `index.html`, `app.css`, `app.js` | The app shell, styles, views and state |
| `engine.js` | Budget math (weeks, carry-over, months, plans) |
| `setup.js` | First-time setup: the questions that build a new person's budget |
| `sharing.js` | Sharing a budget between Hesab accounts: invite, accept, people, switch budgets |
| `native.js` | Google sign-in inside the Android and iPhone apps |
| `data.js` | On-device storage, starter budget, CSV and backup |
| `google.js`, `api.js`, `Code.gs` | Google Sheets sync, Apps Script client and backend |
| `account.js`, `account-ui.js`, `config.js` | Hesab accounts (Supabase): sign-in logic, screens, project settings |
| `supabase/` | Database schema and setup guide for accounts |
| `vendor/supabase.js` | Supabase browser library (`npm run vendor` refreshes it), loaded only when accounts are on |
| `charts.js`, `icons.js`, `format.js`, `lists.js` | Charts, icons, formatting, shopping lists |
| `install.js`, `qrcode.js`, `track.js` | Install help, QR codes, anonymous opt-out usage counts |
| `sw.js`, `manifest.webmanifest` | Offline cache and install manifest |
| `home.html`, `privacy.html` | Landing page and privacy policy |
| `tests/` | Unit tests for the engine and data code |

## Development

Requires Node 24 or later (Capacitor needs it).

```sh
npm install      # lint tools only; the app itself has no dependencies
npm start        # http://127.0.0.1:5501/
npm test         # unit tests (node:test)
npm run lint     # ESLint
npm run check    # both, as CI runs them
```

GitHub Actions runs lint and tests on every push to `main` and on pull requests.

When releasing, bump `VERSION` in `track.js` and `package.json`, and the cache name in `sw.js`, so installed phones pick up the new files.

## iPhone and Android apps

The store apps are the same web code packed with [Capacitor](https://capacitorjs.com) (`capacitor.config.json`, `android/`, `ios/`).
`npm run build:www` copies the app into `www/`; `npm run native:sync` also copies it into both native projects.

- **Android:** `npm run android` opens the project in Android Studio. Without Android Studio, the *Native apps* GitHub Action builds a test APK (Actions → the run → Artifacts).
- **iPhone:** needs a Mac to build, so the *Native apps* GitHub Action builds it on a cloud Mac. App Store releases also need an Apple Developer account.
- **Google Play:** run the *Google Play build* workflow (Actions tab). It tries the release build on a virtual phone and then makes the signed AAB to upload. It needs the secrets `ANDROID_UPLOAD_KEYSTORE` (the upload key, PKCS12, base64) and `ANDROID_UPLOAD_PASSWORD`. The version comes from `package.json`.
- **Google sign-in in the apps** (`native.js`) uses Google's own phone software, for the Hesab account and for Google Sheets. The package name `ca.paragenic.hesab` and each Google Play signing key (Play Console → App signing, current and previous) are registered as *Android* OAuth clients in the Google Cloud project of `CLIENT_ID` (`native.js`), the same project Supabase uses. Builds signed with another key, such as the test APK, can't sign in with Google. iPhone also needs an *iOS* client there and its `GIDClientID` and URL scheme in `ios/App/App/Info.plist`.
- **Google Sheets in the apps** use that same project; the website uses its own (`google.js`). Google grants `drive.file` per project, so a sheet the app didn't create is confirmed once on the website (`?join=<id>&app=1`). The app's project needs the Google Drive and Google Sheets APIs, the `drive.file` scope, and the website's address as a redirect URI of `CLIENT_ID`.

## Hosting

Any HTTPS static host works (GitHub Pages, Netlify, Cloudflare Pages). Google sign-in only works on origins added to the Google Cloud OAuth client, and the Picker API key is restricted to the production domain.
