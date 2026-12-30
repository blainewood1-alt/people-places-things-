# Larder

A recipe box for one household. It saves recipes from anywhere, plans meals around the food you already have, and lets Claude read it and write plans and grocery lists into it.

## What it does

- **Import** from Instagram, TikTok, YouTube, Facebook, websites, screenshots, cookbook photos or pasted text.
- **Kitchen** tracks what you have and when it goes off. Suggestions and plans use the soonest to expire first and leave out anything past its date.
- **Cook in** lets you choose a Dutch oven, a skillet, both together, or another pan, and rewrites the method to suit. Versions are saved with the recipe. You can filter recipes by pan, and plans only use cookware you own.
- **Plan** drafts a week for you to approve. **Groceries** lists what's missing by aisle, works without a signal, and puts what you bought back into the kitchen.
- **Cook mode** shows one step at a time, keeps the screen on and runs timers.
- Scaling, US and metric units, favorites, ratings, tags, an avoid list, printing, sharing, undo, backup and restore, dark mode, and installing to a phone's home screen.

## Run it at home

This keeps Larder on a computer that stays on and gives your phone a secure address for it. You need two free apps, on a Mac, Windows or Linux computer:

- [Docker Desktop](https://www.docker.com/products/docker-desktop/), which runs Larder. In its settings, turn on starting when you sign in.
- [Tailscale](https://tailscale.com/download), which provides the address. Sign in to it once.

Then open Terminal (PowerShell on Windows) in this folder:

```sh
docker compose build                # a few minutes the first time
docker compose run --rm setup       # asks for a password and your Anthropic API key
docker compose up -d                # starts Larder
```

Check it at http://localhost:3000 on that computer. **Once the password works**, give it an address:

```sh
tailscale funnel --bg 3000
```

On a Mac, if it says `command not found`, use `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in place of `tailscale`. On Windows, open PowerShell as an administrator.

The first time, Tailscale shows a link where you allow this. It then prints an address ending in `.ts.net`. Open that on your phone. Anyone who has the address can reach the sign-in page, so use a strong password. `tailscale funnel --https=443 off` closes it.

- **Keep the computer awake:** turn off automatic sleep in its power settings.
- **Change the password or key:** run `docker compose run --rm setup` and `docker compose up -d` again.
- **Update Larder:** in this folder, run `curl -L https://github.com/blainewood1-alt/people-places-things-/archive/refs/heads/claude/awesome-dirac-3xdvyd.tar.gz | tar xz --strip-components 2 '*/recipe-app/*'` on a Mac, then `docker compose up -d --build`. Your `.env` isn't touched. Your recipes are stored separately and stay.
- **Back up:** use Settings → Backup now and then, and keep the file somewhere else. `docker compose down -v` deletes your recipes; `docker compose down` doesn't.

yt-dlp, the tool that reads Instagram and other sites, updates itself daily.

## Run it without Docker

Needs Node 22.13 or newer.

```sh
npm install
cp .env.example .env    # set APP_PASSWORD and ANTHROPIC_API_KEY
npm start               # http://localhost:3000
```

For video reading, also install `ffmpeg` and `yt-dlp` (`pip install "yt-dlp[default,curl-cffi]"`, version 2025.11 or newer; Instagram needs the `curl-cffi` part). Keep yt-dlp updated, because the sites it reads change often.

### What needs an API key

| Without a key | With `ANTHROPIC_API_KEY` |
| --- | --- |
| Websites that publish standard recipe data (most do) | Any website |
| Captions with labelled "Ingredients" and "Method" lists | Any caption, plus transcripts and on-screen text in videos |
| Plans picked by what's on hand and expiring | Plans that also take requests and can include new recipes |
| Short tips for each pan | The whole method rewritten for your pans |
| | Photos, screenshots, receipts, and questions about a recipe |

The key is billed by use. The default model is Claude Opus 5.6, which needs 30-day data retention on your Anthropic account. Set `LARDER_MODEL` to use another current Claude model.

## Put it online

Your phone and the Claude app need a public https address. Any host that runs a Dockerfile with a persistent disk works, such as Fly.io, Railway or Render. For a home computer, see above.

1. Deploy this folder with its `Dockerfile`.
2. Mount a persistent disk at `/data`. **Everything you save lives there.** The app runs as uid 1000, so the disk must be writable by it.
3. Set `APP_PASSWORD`, `ANTHROPIC_API_KEY`, `PUBLIC_URL` and `TRUST_PROXY=1`.

GitHub Pages can't run it: Larder needs a server.

## Save from Instagram and other apps

Open **Settings → Save from other apps** on your phone. Android shows the Larder icon in the share menu once it's installed. iPhone uses a "Save to Larder" shortcut, because Apple doesn't let web apps into the share menu.

## Connect Claude

1. In Larder, open **Settings → Connect Claude** and copy the private link.
2. In Claude, open **Settings → Connectors → Add custom connector** and paste it.
3. Ask: "Plan dinners this week from my Larder, using what expires first, then make the grocery list."

In Claude Code: `claude mcp add --transport http larder <link>`

Claude can also save recipes from photos you send it, update your kitchen and write versions for other pans, with no API key. The link works like a password. Replace it in Settings if it gets out.

## Limits worth knowing

- Instagram limits how often a server can look at posts without signing in, and hides some posts entirely. Larder spaces out its requests and retries for about an hour. If a post stays closed, share a screenshot or a screen recording of it: that works for anything you can see. Larder never asks for your Instagram login, because using one this way can get an account flagged.
- YouTube may refuse cloud servers with a "not a bot" check. A home server is more reliable for both.
- A recipe that's only spoken needs captions on the video. Larder reads transcripts and on-screen text; it doesn't transcribe audio.
- Dates marked `~` are estimates for typical storage. The avoid list checks ingredient names, not labels.
- One shared password per household; there are no separate accounts.

## Development

`npm test` runs the suite against local stand-ins, with no network or key. It needs `ffmpeg`.

- `server/`: `importer.js` runs imports (`fetch.js`, `extract.js` and `social.js` read sources), `ai.js` holds every Claude call, `planner.js` ranks, plans and builds lists, `mcp.js` is the assistant connection, `db.js` is SQLite storage.
- `shared/`: ingredient and cookware logic used by both server and browser.
- `public/`: the interface. Plain modules, no build step.
