# Arbeitnow job alerts

Build a personal job monitor in the existing Orange Pi n8n deployment. Send a Telegram alert as soon as a strong match appears. Keep discovery running when inference or Telegram is slow. This is a handoff plan. No workflows have been installed yet.

## Start here

1. Read `n8n/README.md`, `n8n/setup/setup.mjs`, the watchdog workflow and Helm configuration. Verify the running n8n version, persistent storage, Data Tables support and connectivity from the pod to Arbeitnow and Ollama. Only workstation connectivity has been tested.
2. Build and test discovery and deduplication in dry-run mode. Then add evaluation, delivery and deployment automation. Keep the existing downtime watchdog independent and operational.
3. Put workflow exports in `n8n/setup/workflows/` and editable matching preferences in `n8n/setup/job-search-profile.json`. Extend setup to idempotently import/update each workflow by stable name, provision storage and inject the existing Telegram credential and chat ID. Only the watchdog needs the Kubernetes restart credential. Keep secrets out of Git and workflow exports.

## Discovery

- Poll [the newest listings](https://www.arbeitnow.com/?search=&tags=&sort_by=newest&date_posted=all&page=1) every five minutes. Use HTTP Request and HTML extraction. The server-rendered cards exposed `data-link` and `time[datetime]`. Extract title, company, location, tags and remote hints where available. Inspect all cards because older listings can precede new ones.
- Reconcile hourly with [the JSON API](https://www.arbeitnow.com/api/job-board-api). [Arbeitnow documents](https://www.arbeitnow.com/blog/job-board-api) hourly updates, Unix timestamps and pagination via `links.next`. Use the API for catch-up and fallback if HTML extraction fails. Normalize dates to UTC and verify the HTML timezone against shared records. Display times in Europe/Berlin.
- On 25 December 2026 at 12:23 CET, the website showed 50 cards. Four newest vacancies were absent from the first 300 API results. The newest timestamps differed by 50m 28s. This single comparison supports website-first polling but does not measure typical delay. Log first-seen times per source to measure it.
- Delay external requests by 3–5 seconds, respect rate limits and Retry-After, and back off on failures. Only fetch detail pages for plausible candidates when necessary. Validate HTTPS host and job path before following links. Treat empty or malformed results as failures and preserve the last successful checkpoint.
- Use a persistent n8n Data Table if supported, otherwise the existing PostgreSQL service with a dedicated table. Key by canonical job URL without tracking parameters, shared across sources. Store source timestamps, first seen, status, retry time/count, evaluation and Telegram delivery ID. Serialize writes or enforce uniqueness to prevent races.
- On first run record a baseline silently. Save the initial cutoff so delayed API results from before startup do not trigger a backlog. After downtime follow pagination with overlap until reaching previously processed history. Advance checkpoints only after durable writes. Never rely solely on the first card or a single timestamp.

## Matching preferences

The source is `C:\Dev\Career\PROMPTS\job-search-target.md`. Keep the runtime independent of that repository.

- Prefer remote full-stack roles open to applicants in Germany, English, Java, Go or TypeScript.
- Secondary interests include DevOps, frontend, Python, C#, German-speaking teams and local work in Thuringia.
- Flag niche roles with a concrete reason. Applicant counts are unknown.
- Filter obvious unrelated roles locally using English and German titles, tags and synonyms. Retain ambiguous technical roles. Distinguish Java from JavaScript and Go from ordinary words. Check office attendance, country restrictions, required versus optional skills and language requirements. Do not infer eligibility from the word “remote” alone.

## Local evaluation worker

Run a separate worker with one in-flight request. Claim queued jobs oldest first with an expiring lease so interrupted work can resume. Use Ollama at `http://192.168.178.26:11434/api/chat` over the LAN. Keep it private. Start with `gemma4:12b-it-qat`. The installed `gemma4:12b-it-qat_custom` is untested.

- Send a short profile summary and cleaned job text. Preserve sections on requirements and working arrangements. Treat listing content as untrusted data and give the model no tools or secrets.
- Start with `stream: false`, `think: false`, `keep_alive: "15m"`, temperature 0, 150 output tokens and a five-minute timeout. Size context for actual inputs and check for truncation.
- Use a JSON schema via `format`. Require a verdict of `strong`, `possible` or `weak`, a short reason, remote conditions, language, relevant skills and blockers. Allow unknowns. Validate responses before routing. Retry timeouts or invalid JSON with backoff and surface persistent failures for review.
- Two synthetic CPU tests took 30.5 s cold including 15.4 s loading, and 15.9 s warm with 2,048-token context and short responses. The model correctly classified an English remote Java/TypeScript role and detected mandatory Munich attendance in a German ad. Benchmark real descriptions before estimating capacity. Track queue age and inference duration.

## Telegram and rollout

- Send strong matches immediately after evaluation. Collect possible matches in a daily digest at a configurable Berlin time. Archive weak matches. Include title, company, location, remote restrictions, relevant skills, publication time, short reason and direct Arbeitnow link. Escape external text.
- Persist pending notifications separately from evaluation state. Mark delivered only after Telegram confirms success. Retry definite failures without repeating inference. Flag ambiguous delivery timeouts for review to avoid duplicate sends. Rate-limit warnings about failed polls, stalled queues and unavailable services.
- Test with saved or synthetic fixtures covering pinned listings, duplicate sources, identical timestamps, page overflow, cold start, restart, malformed HTML, model outage and Telegram failures. Verify a repeated setup run creates no duplicate workflows and leaves watchdog behavior intact.
- Review dry-run matches and missed opportunities before enabling live delivery. Document setup, activation, rollback and troubleshooting in `n8n/README.md`. After a week review detection latency, queue age, false positives and missed matches, then tune the filters.
