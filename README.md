# ExecShield

ExecShield is a single-user CEO inbox triage app for Gmail. It connects to Gmail, syncs unread and recent messages, ranks them with a server-side AI provider, highlights risk, generates reply variants, and can create or send Gmail replies only after explicit user action.

## Stack

- Next.js App Router
- TypeScript
- Tailwind CSS
- Prisma
- SQLite
- `googleapis` for Gmail
- OpenRouter or Gemini through a provider abstraction

## Local Setup

1. Install dependencies:

```bash
npm install
```

2. Copy `.env.example` to `.env.local`.

3. Generate an encryption key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

4. Fill in `.env.local`:

```env
DATABASE_URL="file:./dev.db"

GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
GOOGLE_REDIRECT_URI="http://localhost:3000/api/auth/google/callback"

TOKEN_ENCRYPTION_KEY="replace-with-32-byte-hex-key"

AI_PROVIDER="openrouter"

OPENROUTER_API_KEY=""
OPENROUTER_MODEL="openrouter/free"
OPENROUTER_SITE_URL="http://localhost:3000"
OPENROUTER_APP_NAME="ExecShield"

GEMINI_API_KEY=""
GEMINI_MODEL="replace-with-gemini-model"

ENABLE_CALENDAR="false"
```

5. Create and migrate the SQLite database:

```bash
npx prisma migrate dev
```

6. Start the dev server:

```bash
npm run dev
```

7. Open:

```txt
http://localhost:3000
```

You can inspect the SQLite database with:

```bash
npx prisma studio
```

Important: after changing `.env.local`, restart `npm run dev`. Next.js will not reliably pick up OAuth or AI provider credentials until the dev server restarts.

## Google Setup

1. Go to Google Cloud Console.
2. Create or select a project.
3. Enable Gmail API.
4. Configure OAuth consent screen.
5. Add yourself as a test user.
6. Create OAuth Client ID.
7. Application type: Web application.
8. Add Authorized redirect URI:

```txt
http://localhost:3000/api/auth/google/callback
```

9. Add these Gmail scopes:

```txt
https://www.googleapis.com/auth/gmail.readonly
https://www.googleapis.com/auth/gmail.compose
https://www.googleapis.com/auth/gmail.send
```

10. Copy client ID and secret into `.env.local`.
11. Restart the dev server.

## Calendar Integration

Calendar tools are prepared behind `ENABLE_CALENDAR="false"`, but Calendar is not connected yet. Enabling Calendar later will require Google Calendar API scopes and an OAuth consent update. ExecShield should always show a preview and require confirmation before creating calendar events.

## OpenRouter Setup

1. Create an OpenRouter account.
2. Create an API key.
3. Add the key to `.env.local`.
4. Set OpenRouter as the active provider:

```env
AI_PROVIDER="openrouter"
OPENROUTER_API_KEY=""
OPENROUTER_MODEL="openrouter/free"
OPENROUTER_SITE_URL="http://localhost:3000"
OPENROUTER_APP_NAME="ExecShield"
```

Use `OPENROUTER_MODEL="openrouter/free"` for testing. Free models, rate limits, and availability can change and may fail under load. If a model needs credits, switch to a free model or add credits in OpenRouter.

After changing `.env.local`, restart `npm run dev`.

## Gemini Setup

1. Go to Google AI Studio.
2. Create an API key.
3. Add it to `.env.local`:

```env
AI_PROVIDER="gemini"
GEMINI_API_KEY=""
GEMINI_MODEL="replace-with-gemini-model"
```

AI calls are made only from server-side route handlers. Free AI tiers are fine for a demo, but they may have rate limits and may not be suitable for sensitive production email data.

If Gemini returns quota errors such as free-tier request limits, try another Gemini model, use another API key, or switch to local demo mode:

```env
AI_PROVIDER="mock"
```

`AI_PROVIDER="mock"` uses simple local rules for demo triage. It does not call an external AI provider. After changing `AI_PROVIDER`, `OPENROUTER_MODEL`, `OPENROUTER_API_KEY`, `GEMINI_MODEL`, or `GEMINI_API_KEY`, restart `npm run dev`.

## Common Issue: Missing Env Variables

If the app says environment variables are missing:

- Check `.env.local` exists in the project root.
- Check variable names match exactly.
- Restart `npm run dev`.
- Do not put quotes incorrectly around multiline values.
- Make sure the redirect URI in Google Cloud exactly matches the app:

```txt
http://localhost:3000/api/auth/google/callback
```

You can also open:

```txt
http://localhost:3000/setup
```

The setup page shows whether Google OAuth, the active AI provider, SQLite, Prisma, and Gmail connection checks are configured. It never reveals secret values.

## How To Use

1. Open the dashboard.
2. Click `Connect Gmail`.
3. Complete Google OAuth.
4. Click `Sync Inbox`.
5. Click `Run AI Triage`.
6. Expand a message to review summary, action, priority reason, risk, and body.
7. Generate reply variants.
8. Edit, copy, create a Gmail draft, or send only after confirmation.

## Security Notes

- Google OAuth secrets, refresh tokens, and AI provider keys are never exposed to the browser.
- Gmail refresh tokens are encrypted with AES-256-GCM before being stored in SQLite.
- Tokens are never stored in localStorage, sessionStorage, or browser cookies.
- Attachments are not sent to AI. ExecShield only records whether an attachment exists.
- Email body text sent to AI is bounded to a short excerpt.
- Replies are never auto-sent.
- Sending requires a click and confirmation modal.
- Assistant actions create previews first; sending requires the Apply confirmation modal.
- Calendar events are not created automatically.
- Medium and high risk messages show an extra verification warning.

## Limitations

- This is a local single-user MVP, not a multi-user SaaS.
- Sending uses the Gmail send API and requires the Gmail send scope.
- The app stores synced message text locally in SQLite for the demo workflow.
