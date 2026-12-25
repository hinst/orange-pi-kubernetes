# Arbeitnow job alerts

Build a personal job monitor in the existing Orange Pi n8n deployment. Immediately notify via Telegram for scores of 50% or higher and archive lower scores silently. Keep discovery running when inference or Telegram is slow. The four Jobs workflows are installed. See `n8n/README.md` for operations and rollout.

## Start here

1. Read `n8n/README.md`, `n8n/setup/setup.mjs`, the watchdog workflow and Helm configuration. Verify the running n8n version, persistent storage, Data Tables support and connectivity from the pod to Arbeitnow and Ollama. The n8n 2.50.9 pod reached both services during rollout.
2. Build and test discovery and deduplication in dry-run mode. Then add evaluation, delivery and deployment automation. Keep the existing downtime watchdog independent and operational.
3. Put workflow builders in `n8n/setup/workflows/` and editable matching preferences in `n8n/setup/job-search-profile.key-file.json`. Extend setup to idempotently import/update each workflow by stable name, provision storage and inject the dedicated Jobs Telegram credential and chat ID. Only the watchdog needs the Kubernetes restart credential. Keep secrets out of Git and workflow exports.

## Discovery using Arbeitnow HTML pages only

- Poll [the newest listings](https://www.arbeitnow.com/?search=&tags=&sort_by=newest&date_posted=all&page=1) every five minutes with n8n HTTP Request and HTML nodes. Use only listing and vacancy detail pages for discovery, catch-up and retries. The first page showed 50 cards during testing, including older listings above recent ones.
- Parse every card. Extract the job URL from `data-link`, publication time from `time[datetime]`, and title, company, location, tags and remote hints where available. Preserve the raw timestamp until the site's timezone is verified. Record first-seen times in UTC and display times in Europe/Berlin.
- Use the n8n PostgreSQL database for atomic queue claims and the Job matches Data Table for review. Key by canonical job URL without tracking parameters. Store publication time, first seen, status, retry time/count, evaluation and Telegram delivery ID. Serialize writes or enforce uniqueness to prevent races.
- On the first successful poll, record page 1 silently and save a few recent regular listing URLs as the checkpoint. Exclude pinned cards from this checkpoint. Save the initial publication cutoff to suppress older vacancies encountered during later catch-up.
- On subsequent polls, process the entire first page. If it contains no regular listing from the previous checkpoint, follow the HTML next-page links in newest-first order until a page overlaps that checkpoint or the listing ends. Process the entire overlapping page. Deduplicate across pages. Advance the checkpoint to the latest first-page URLs only after the full scan is saved successfully.
- Delay requests to Arbeitnow by 3–5 seconds, respect rate limits and Retry-After, and back off on failures. Validate the HTTPS host and expected paths before following links. Fetch vacancy detail pages only for plausible candidates after local filtering.
- Treat empty or malformed listings and repeated pagination loops as failed scans. Preserve the previous checkpoint, retry from page 1 and send a rate-limited Telegram warning if failures persist.

## Matching preferences

The source is `C:\Dev\Career\PROMPTS\job-search-target.md`. Keep the runtime independent of that repository.

Use the local, Git-ignored `n8n/setup/job-search-profile.key-file.json` for personalization. Setup should validate it and supply its preferences, candidate evidence and evaluation instructions to the worker. If missing, stop job-alert setup with a clear message and leave the watchdog alone. Keep the profile out of tracked exports. Refresh it manually from the search target, English résumé and experience notes when preferences or skills change.

- Prefer remote full-stack roles open to applicants in Germany, English, Java, Go or TypeScript.
- Secondary interests include DevOps, frontend, Python, C#, German-speaking teams and local work in Thuringia.
- Flag niche roles with a concrete reason. Applicant counts are unknown.
- Filter obvious unrelated roles locally using English and German titles, tags and synonyms. Retain ambiguous technical roles. Distinguish Java from JavaScript and Go from ordinary words. Check office attendance, country restrictions, required versus optional skills and language requirements. Do not infer eligibility from the word “remote” alone.

## Local evaluation worker

Run a separate worker with one in-flight request. Claim queued jobs oldest first with an expiring lease so interrupted work can resume. Use Ollama at `http://192.168.178.26:11434/api/chat` over the LAN. Keep it private. Start with `gemma4:12b-it-qat`. The installed `gemma4:12b-it-qat_custom` is untested.

- Send a short profile summary and cleaned job text. Preserve sections on requirements and working arrangements. Treat listing content as untrusted data and give the model no tools or secrets.
- Use `stream: false`, `think: false`, `keep_alive: "15m"`, temperature 0, 180 output tokens, an 8,192-token context and a five-minute timeout. Check for truncation on longer vacancies.
- Use a JSON schema via `format`. Require an integer fit score from 0 to 100, a short reason, remote conditions, language, relevant skills and blockers. Allow unknowns for missing vacancy facts. Retry timeouts and invalid responses, including missing or out-of-range scores, with backoff and surface persistent failures for review.
- After validation, compute the action in n8n with `score >= 50 ? "Notify" : "Archive"`. Store the score and action with the evaluation. Test that 0 and 49 produce `Archive`, 50 and 100 produce `Notify`, and invalid scores trigger neither action.
- Two synthetic CPU tests took 30.5 s cold including 15.4 s loading, and 15.9 s warm with 2,048-token context and short responses. The model correctly classified an English remote Java/TypeScript role and detected mandatory Munich attendance in a German ad. Benchmark real descriptions before estimating capacity. Track queue age and inference duration.

## Telegram and rollout

- For `Notify`, send one immediate Telegram alert with the fit percentage, title, company, location, remote restrictions, relevant skills, publication time, short reason and direct Arbeitnow link. Escape external text. For `Archive`, retain the evaluation in storage without sending a message.
- Persist pending notifications separately from evaluation state. Mark delivered only after Telegram confirms success. Retry definite failures without repeating inference. Flag ambiguous delivery timeouts for review to avoid duplicate sends. Rate-limit warnings about failed polls, stalled queues and unavailable services.
- Test with saved or synthetic fixtures covering pinned listings, duplicate cards across pages and polls, identical timestamps, multi-page catch-up after downtime, interrupted pagination, cold start, restart, malformed HTML, model outage and Telegram failures. Verify a repeated setup run creates no duplicate workflows and leaves watchdog behavior intact.
- Review dry-run matches and missed opportunities before enabling live delivery. Document setup, activation, rollback and troubleshooting in `n8n/README.md`. After a week review detection latency, queue age, false positives and missed matches, then tune the filters.
