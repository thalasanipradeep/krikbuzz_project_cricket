# Krikbuzz Live
Node, Express, ws, SQLite (built in) and a plain HTML client.

## Run
    npm install
    cp .env.example .env    # Windows: copy .env.example .env
    npm start               # http://localhost:3000
    npm test

GROQ_API_KEY is optional. Without it: template commentary, keyword Q&A, word-list moderation.
The admin account is created from ADMIN_EMAIL and ADMIN_PASSWORD.

## Conventions
Overs are numbered 1-20 in the API. Only the next unstarted over accepts predictions.

## Walkthrough answers
- Reconnect: the client sends its last seq; the server replays from the DB and subscribes in the same synchronous block.
- No invented stats: the LLM only classifies the question; code computes the numbers. Commentary with other numbers is rejected.
- At 100,000 fans: one Node process breaks first (fan-out CPU, memory, reconnect replay storms). Next: several WS nodes with Redis pub/sub, cached recent balls, a CDN, Postgres, one separate simulator.

## Not done yet
Redis scale-out, innings summary, push, PWA, voice.

## Deploy
Any Node host with WebSockets. Build: npm install. Start: npm start. Run ONE instance.
Use a persistent disk and point DB_FILE at it, or data is lost on redeploy.
