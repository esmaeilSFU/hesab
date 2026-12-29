# Setting up Hesab accounts (Supabase)

About 15 minutes, once. Until `config.js` has a URL and key, the app works as before with no account features.

## 1. Create the project

1. Sign up at [supabase.com](https://supabase.com) and create a new project (Free plan).
   Pick the region closest to your users. Save the database password in your password manager.
2. **SQL Editor → New query**: paste all of [`schema.sql`](schema.sql) and press **Run**. It should say *Success. No rows returned*.
   The file is safe to run again: after pulling a newer version of Hesab, run it again to add new tables (for example the ones for sharing budgets). Run it **before** publishing the new app version.

## 2. Connect the app

1. **Project Settings → API**: copy the **Project URL** and the **anon / publishable** key.
2. Put both in [`config.js`](../config.js). Both are safe to publish: the tables are protected by row-level security.
   Never use the **service_role / secret** key in the app.

## 3. Sign-in links and redirects

**Authentication → URL Configuration**

- **Site URL:** `https://hesab.paragenic.ca/`
- **Redirect URLs:** add the Site URL and the old address `https://esmaeilsfu.github.io/hesab/**` (it stays up for people who haven't moved), plus `http://127.0.0.1:5501/` and `http://localhost:5501/` for local testing. These are used by Google sign-in.

## 4. Email and password

**Authentication → Sign In / Providers → Email**: on, with **Confirm email** on.

- **Password:** minimum length 8; require letters and digits.
- **Leaked password protection**, if your plan offers it: on.

The built-in email sender only sends a few emails an hour and is meant for testing. Before launch, set up
**Authentication → Emails → SMTP Settings** with a sender such as Resend (free for about 3,000 emails a month), using an address on your own domain.

### Email templates (required)

Hesab asks people to type a **code** from the email instead of tapping a link: on iPhone a link opens in Safari,
which doesn't share storage with the app installed on the Home Screen, so a link would sign in the wrong place.

**Authentication → Emails → Templates.** Replace two templates:

**Confirm signup**: Subject `Your Hesab code: {{ .Token }}`, Body:

```html
<h2>Welcome to Hesab</h2>
<p>Enter this code in the app to finish creating your account:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:4px">{{ .Token }}</p>
<p>The code works for one hour. If you didn't sign up for Hesab, you can ignore this email.</p>
```

**Reset password**: Subject `Reset your Hesab password: {{ .Token }}`, Body:

```html
<h2>Reset your Hesab password</h2>
<p>Enter this code in the app to choose a new password:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:4px">{{ .Token }}</p>
<p>The code works for one hour. If you didn't ask for this, you can ignore this email; your password stays the same.</p>
```

**Authentication → Sign In / Providers → Email**: set **Email OTP expiration** to `3600` seconds (one hour), which is what the emails promise.

## 5. Sign in with Google

1. In [Google Cloud Console](https://console.cloud.google.com/) → the same project as the Sheets sign-in →
   **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**, named *Hesab accounts*.
   - Authorized JavaScript origins: `https://hesab.paragenic.ca` and `https://esmaeilsfu.github.io`
   - Authorized redirect URIs: the **Callback URL** shown in Supabase under **Authentication → Sign In / Providers → Google**
     (it looks like `https://<project-ref>.supabase.co/auth/v1/callback`).
2. Copy the new client ID and client secret into that Google provider in Supabase and turn it on.
3. **OAuth consent screen:** app name *Hesab*, your support email, logo, and links to `privacy.html` and, once it exists, the terms page.
   Scopes for accounts are only `openid`, `email` and `profile`.

## 6. Check it

Open the app → Settings → **Sign in to Hesab**:

- Create an account with email → type the code from the email → you are signed in.
- Sign out, then use **Forgot password?** → type the code → choose a new password.
- **Continue with Google**.
- Change your name on the Account page and reopen the app: it stays.
- Delete the account: it disappears from **Authentication → Users**, and its row from the `profiles` table.

## Later

- **Production:** move to the Pro plan before real users depend on it. Free projects pause after a week with no activity and have no daily backups.
- **Sign in with Apple:** needs an Apple Developer account (99 USD a year). Add it before an App Store release.
- **Email sender:** testing uses Gmail SMTP (App Password, 500 emails a day). Before launch, switch SMTP to Resend with an address on your own domain.
