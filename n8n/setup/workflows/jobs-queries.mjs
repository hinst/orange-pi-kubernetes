//@ts-check
export const start = `
UPDATE job_alerts.scan SET lease=gen_random_uuid(), until_at=now()+interval '10 minutes',
  failures=CASE WHEN lease IS NULL THEN failures ELSE failures+1 END
WHERE next_poll<=now() AND (until_at IS NULL OR until_at<now())
RETURNING jsonb_build_object('lease',lease,'checkpoint',checkpoint,'cutoff',cutoff,'pages','[]'::jsonb,
  'url','https://www.arbeitnow.com/?search=&tags=&sort_by=newest&date_posted=all&page=1') AS scan`;

export const save = `
WITH page AS (SELECT $1::jsonb AS p),
locked AS (SELECT p,checkpoint IS NULL AS initial FROM page,job_alerts.scan
  WHERE lease=(p->>'lease')::uuid FOR UPDATE OF scan),
saved AS (INSERT INTO job_alerts.vacancy(url,card,state)
  SELECT c->>'url',c,CASE WHEN initial OR c->>'published'<p->>'cutoff' THEN 'baseline'
    WHEN (c->>'candidate')::boolean THEN 'queued' ELSE 'filtered' END
  FROM locked CROSS JOIN LATERAL jsonb_array_elements(p->'cards') c
  ON CONFLICT(url) DO NOTHING)
UPDATE job_alerts.scan s SET
  checkpoint=CASE WHEN p->>'url' IS NULL THEN ARRAY(SELECT jsonb_array_elements_text(p->'head')) ELSE checkpoint END,
  cutoff=p->>'cutoff', until_at=CASE WHEN p->>'url' IS NOT NULL THEN now()+interval '10 minutes' END,
  lease=CASE WHEN p->>'url' IS NOT NULL THEN lease END,
  last_ok=CASE WHEN p->>'url' IS NULL THEN now() ELSE last_ok END,
  next_poll=now()+interval '4 minutes', failures=0
FROM locked WHERE s.lease=(p->>'lease')::uuid RETURNING p-'cards' AS scan`;

export const failScan = `
UPDATE job_alerts.scan SET failures=failures+1,lease=NULL,until_at=NULL,
 next_poll=now()+make_interval(secs=>greatest(least(3600,150*power(2,least(5,failures))),($1::jsonb->>'delay')::int))
WHERE lease=($1::jsonb->>'lease')::uuid`;

export const ollamaTimeoutMinutes = 30;
// Leave time for the vacancy fetch and saving the result before another worker can claim it.
export const claim = `
WITH worker AS (
 UPDATE job_alerts.scan SET worker=gen_random_uuid(),worker_until=now()+interval '${ollamaTimeoutMinutes + 2} minutes'
 WHERE (worker_until IS NULL OR worker_until<now()) AND EXISTS
 (SELECT 1 FROM job_alerts.vacancy WHERE state IN ('queued','running') AND due<=now())
 RETURNING worker,worker_until)
UPDATE job_alerts.vacancy SET state='running',due=worker_until,claim=worker,attempts=attempts+1
FROM worker WHERE url=(SELECT url FROM job_alerts.vacancy WHERE state IN ('queued','running')
 AND due<=now() ORDER BY seen, url LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING claim,card`;

export const finish = `
WITH input AS (SELECT $1::jsonb AS p), released AS (
 UPDATE job_alerts.scan SET worker=NULL,worker_until=NULL FROM input WHERE worker=(p->>'claim')::uuid RETURNING p)
UPDATE job_alerts.vacancy SET evaluation=p->'evaluation',issue=p->>'issue',
 evaluated=CASE WHEN p?'evaluation' THEN now() END,
 state=CASE WHEN NOT (p?'evaluation') THEN 'queued'
   WHEN p->'evaluation'->>'action'='Notify' THEN 'pending' ELSE 'archived' END,
 due=CASE WHEN p?'evaluation' THEN now() ELSE now()+make_interval(secs=>greatest(
    least(3600,30*power(2,least(attempts,7))), (p->>'delay')::int)) END,
 attempts=CASE WHEN p?'evaluation' THEN 0 ELSE attempts END
FROM released WHERE claim=(p->>'claim')::uuid AND state='running' RETURNING url,state`;

export const results = `
SELECT url,card->>'title' AS title,card->>'company' AS company,card->>'location' AS location,
 card->>'published' AS published, (evaluation->>'score')::int AS score,evaluation->>'action' AS action,
 evaluation->>'reason' AS reason,evaluation->>'remote' AS remote,evaluation->>'language' AS language,
 evaluation->>'skills' AS skills,evaluation->>'blockers' AS blockers
FROM job_alerts.vacancy WHERE evaluation IS NOT NULL AND NOT synced ORDER BY evaluated LIMIT 10`;

export const send = `
WITH stale AS (UPDATE job_alerts.vacancy SET state='review',issue='Telegram confirmation missing'
 WHERE state='sending' AND due<now()),
health AS (SELECT CASE WHEN failures>=3 OR coalesce(last_ok,next_poll)<now()-interval '30 minutes'
 THEN 'Listing scans are failing.' WHEN EXISTS (SELECT 1 FROM job_alerts.vacancy WHERE
 state='review' OR (state IN ('queued','running','pending') AND attempts>=3)
 OR (state='queued' AND seen<now()-interval '2 hours')) THEN 'Check retries, queue age and unconfirmed deliveries.' END AS warning
 FROM job_alerts.scan),
warn AS (UPDATE job_alerts.scan SET last_warning=now() FROM health WHERE warning IS NOT NULL
 AND (last_warning IS NULL OR last_warning<now()-interval '6 hours') RETURNING warning),
outbox AS (UPDATE job_alerts.vacancy SET state='sending',attempts=attempts+1,claim=gen_random_uuid(),
 due=now()+interval '5 minutes' WHERE url=(SELECT url FROM job_alerts.vacancy
 WHERE state='pending' AND due<=now() AND NOT EXISTS (SELECT FROM warn)
 ORDER BY evaluated LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING claim,card,evaluation)
SELECT *,null::text AS warning FROM outbox UNION ALL SELECT null,null,null,warning FROM warn`;

export const receipt = `
WITH input AS (SELECT $1::jsonb AS p)
UPDATE job_alerts.vacancy SET message_id=(p->>'id')::bigint,
 state=CASE WHEN p->>'id' IS NOT NULL THEN 'sent' WHEN (p->>'retry')::boolean THEN 'pending' ELSE 'review' END,
 issue=CASE WHEN p->>'id' IS NULL THEN 'Telegram delivery failed or unconfirmed' END,
 due=now()+make_interval(secs=>least(3600,60*power(2,least(attempts,6)))),
 sent_at=CASE WHEN p->>'id' IS NOT NULL THEN now() END
FROM input WHERE state='sending' AND claim=(p->>'claim')::uuid`;
