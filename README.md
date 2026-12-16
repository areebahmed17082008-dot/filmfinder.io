# FilmFinder

FilmFinder is a fast, web-based recommendation engine that helps you discover movies and TV shows from moods, genres, plot points or decades, with a retro pixel-style interface.

It also works like a lightweight Letterboxd:

- **Diary**: log what you watched, with date, star rating (half stars), like, rewatch flag and a short review
- **Lists**: your own collections, reorderable
- **Stats**: ratings, favourite genres, decades and a month-by-month chart
- **Watchlist**: save titles to watch later
- **Import / export**: Letterboxd CSV (`diary.csv`, `ratings.csv`, `watched.csv`, `watchlist.csv`) and a full JSON backup
- **Accounts (optional)**: sign up to sync everything across devices. Without an account, everything is stored in the browser.
- **Real posters (optional)**: add a free TMDB key and posters appear on every film

## Deploy on Netlify (free)

No database or server to manage. Accounts and synced data use Netlify Functions and Netlify Blobs, both included in the free plan.

1. Push this repo to GitHub (already done if you are reading this there).
2. In Netlify choose **Add new site > Import an existing project**, pick this repo and leave the settings as they are. `netlify.toml` already sets everything up.
3. Deploy. Accounts and sync work straight away.

Optional settings (Site configuration > Environment variables):

| Variable | What it does |
| --- | --- |
| `TMDB_API_KEY` | Turns on real posters. Free key from <https://www.themoviedb.org/settings/api> (the v3 key or the v4 read token both work). |
| `JWT_SECRET` | A long random string used to sign login tokens. If you skip it, a random secret is created once and kept in Netlify Blobs. |

Then edit the contact email in `index.html` (search for the `mailto:` link and the `CONTACT` constant) if you want a different one.

## Run it locally

```bash
npm install
npm run dev      # starts the site and the API with Netlify's local emulator, http://localhost:8888
npm test         # API tests, no Netlify account needed
```

Opening `index.html` directly (or any static host) still works: search, watchlist, diary, lists and stats run in the browser. Only account sign-in, sync and TMDB posters need the Netlify functions.

## How it is built

- `index.html`: the whole front end (vanilla JS, no build step)
- `netlify/functions/api.mjs`: one function behind `/api/*`: `signup`, `login`, `me`, `library` (sync), `account`, `tmdb`
- Passwords are hashed with scrypt, sessions are signed 30-day tokens, and each user's library is merged server-side so edits from two devices never overwrite each other.

Not built yet: public profiles, following other users, and a feed.
