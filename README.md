# Reading Shelter

Your reading app: a built-in English to Vietnamese dictionary, saved words and quotes, a daily review deck, your Goodreads shelves with halftone book covers, and an iPhone widget.

Setup takes about 15 minutes, once. You need a free GitHub account and a free Supabase account.

## 1. Put the app online (GitHub Pages)

1. Sign in at github.com and create a new repository named `reading-shelter`. Set it to **Public** (free GitHub Pages needs that). Your words and quotes are not stored in the repository, so they stay private.
2. In the new repository, click **uploading an existing file**. Unzip `reading-shelter.zip` on your laptop and drag everything inside the `reading-shelter` folder into the page, including the `.github` folder. (On a Mac, press Cmd+Shift+. in Finder to see the hidden `.github` folder.) Click **Commit changes**.
3. Go to **Settings > Pages**. Under "Build and deployment", pick **Deploy from a branch**, branch `main`, folder `/ (root)`, then **Save**. After a minute your app is live at `https://YOUR-GITHUB-NAME.github.io/reading-shelter/`.
4. Go to **Actions**, click **I understand my workflows, go ahead and enable them** if asked, open **Goodreads shelves**, and click **Run workflow**. It reads your read, currently reading and want to read shelves and downloads the covers. After that it runs on its own every 6 hours.

## 2. Turn on sync (Supabase)

1. Sign in at supabase.com and click **New project**. Any name and region (Singapore is closest to Vietnam). Save the database password somewhere; the app does not need it.
2. When the project is ready, open **SQL Editor**, click **New query**, paste everything from `supabase/schema.sql`, and click **Run**.
3. Optional but easier: **Authentication > Sign In / Providers > Email**, turn off **Confirm email**, and save. Then you can sign in right after creating your account.
4. Open **Project Settings > API** (or **Data API**). Copy the **Project URL** and the **anon public** key.

## 3. Sign in on each device

1. Open your app link on your laptop. Go to **Settings**, paste the Project URL and anon key, tap **Save connection**, then **Create account** with your email and a password.
2. On your iPhone, open the same link in **Safari**, tap the Share button, then **Add to Home Screen**. Open the app from the home screen, go to Settings, paste the same URL and key, and **Sign in**.

The dot in the top bar shows sync: green is synced, yellow is syncing, red means sign in again.

## 4. iPhone widget

1. Install **Scriptable** from the App Store (free).
2. Open Scriptable, tap **+**, and paste everything from `widget/reading-shelter-widget.js`.
3. Fill in the four values at the top: your Supabase URL, anon key, app link, and email.
4. Run the script once. It asks for your password and keeps it in the iPhone Keychain.
5. On the home screen, long-press, tap **Edit > Add Widget**, pick **Scriptable**, choose a size, then tap the widget and set **Script** to your Reading Shelter script.

The widget shows a different saved word or quote each hour. Tapping it opens the app.

## 5. Explain a passage (optional, uses Claude, costs a little)

The **Explain** screen (link under the Dictionary search box, and on Quotes) and the **Explain this** button on a saved quote send a passage to Claude and show, in Vietnamese, what it says, the terms in it, the background, and why it matters.

1. Create an account at console.anthropic.com, add credit under **Billing**, and create an API key under **API Keys**.
2. In Supabase, open **Edge Functions > Secrets** and add `ANTHROPIC_API_KEY` with that key. Add `ALLOWED_EMAILS` with your sign-in email, so nobody else who signs up can spend your credit.
3. Deploy the function in `supabase/functions/explain` as `explain` (Supabase CLI: `supabase functions deploy explain --no-verify-jwt`; the function checks the sign-in itself).

It uses Claude Sonnet 5.5 at low effort. One explanation is roughly 1,000 to 2,500 tokens, about US$0.01 to 0.03. Set the `EXPLAIN_MODEL` secret to `claude-haiku-5-5` to make it much cheaper.

## How it works

- **Dictionary**: suggestions as you type (Datamuse), Vietnamese meanings grouped by part of speech (Google Translate), UK and US IPA (Free Dictionary API). Pick a book and tap **Save word**. The last book you used is remembered.
- **Quotes**: tap **Add quote**, then **Take photo**. The text is read on your phone (Tesseract). Trim it to the part you want and save. The first photo downloads about 10 MB of reading data; later ones are faster.
- **Today**: a set of cards each day, mixed words and quotes. Words with fewer showings and newer saves come up more often. Tap the blurred line to see the meaning.
- **Books**: your Goodreads shelves. They start from your Goodreads library export. Every 6 hours the sync job tries to read your shelves from goodreads.com and fetches covers for new books. If Goodreads blocks that, export your library again (Goodreads > My Books > Import and export > Export Library) and tap **Import Goodreads CSV** on the Books screen. You can also add any book by hand with **Add book**. Tap a book to see its words and quotes, set it as your current book, or replace its cover with your own photo.
- **Old data**: Settings > Your data > Import accepts the old `vocab.json`.

## Files

- `index.html`, `app.css`, `app.js`: the app
- `sw.js`, `manifest.webmanifest`, `icons/`: what makes it installable and work offline
- `scripts/goodreads_sync.py`, `.github/workflows/goodreads.yml`: the Goodreads shelf and cover sync
- `data/books.json`, `covers/`: filled by that sync
- `supabase/schema.sql`: the sync table
- `supabase/functions/explain/`: the Explain function (calls Claude with the key kept in Supabase)
- `widget/reading-shelter-widget.js`: the Scriptable widget
