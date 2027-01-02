# Real AI on your own computer

For trying Keepsake with Google Gemini, and for filming it, without deploying anything.
**Use invented content only:** no real memories, names or photos.

This mode may use a key from Gemini's free tier. There, Google uses what is sent "to provide,
improve, and develop Google products and services", and "human reviewers may read, annotate,
and process your API input and output" ([terms](https://ai.google.dev/gemini-api/terms#data-use-unpaid)).
That is why the public site needs a [paid key](AWS_DEPLOYMENT.md) and this mode cannot be
turned on there.

## Start

Once, in the project folder: `npm ci` and `npm --prefix backend ci`. Then, in a terminal window:

```powershell
npm run local:ai
```

1. Paste the Gemini key. It stays hidden, is kept only in that program's memory, and is never
   written to a file, a log or the command line.
2. Open the address it prints, http://127.0.0.1:5173. Only this computer can reach it.
3. Press Ctrl+C in the terminal to stop.

A line at the top of the page says that this is the free tier and how many calls were used
today. Every request to Google counts, photos and second tries included. The count is kept in
`.local-ai/calls.json`, which git ignores, and starts again at midnight Pacific time, like
Google's own quotas. Calls made elsewhere with the same key are not counted.

The program stops after 200 calls a day, or earlier when Google says that the day's quota is
used up. The app then continues with its built-in questions.

**With a paid key** every call costs money. This mode has no limit in dollars, only the number of
calls, and it still says "Free tier".

| To | Command |
| --- | --- |
| change the daily limit of 200 calls | `npm run local:ai -- --max-calls=50` |
| use another model | `$env:GEMINI_MODEL_ID = 'gemini-3.6-flash'` before starting |
| film the app | `npm run local:ai -- --recording` |

## Filming

With `--recording`, the line moves from the page to the title of the browser tab, so the page
itself can be filmed without it. So that this does not happen by accident, the program asks you
to type `invented` each time. The notice that appears before an interview stays as it is,
because it says who receives the words.

## Why visitors cannot end up here

- The code is in `backend/scripts`, which is not part of the Lambda.
- The site accepts a free-tier service only from the development server that this command
  starts. The public build turns AI off when a backend reports the free tier.
- The local API listens on 127.0.0.1 and refuses requests from any other website.
