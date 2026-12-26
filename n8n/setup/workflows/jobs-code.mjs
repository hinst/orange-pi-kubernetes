//@ts-check
// Self-contained functions shared by n8n Code nodes and fixture tests.
/**
 * @param {{cards:string[], links?:string[]}} input
 * @param {{pages:string[], checkpoint:string[] | null, lease?:string, head?:string[], cutoff?:string | null}} scan
 */
export function parsePage(input, scan) {
	const clean = (/** @type {string | undefined} */ text) => (text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g,' ')
		.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#(?:39|x27);/gi,"'").trim();
	const cards = input.cards.map(html => {
		const url = html.match(/data-link="([^"?#]+)/)?.[1];
		const published = html.match(/datetime="([^"]+)"/)?.[1];
		const title = clean(html.match(/<a [^>]*itemprop="url"[^>]*>([\s\S]*?)<\/a>/)?.[1]);
		const company = clean(html.match(/<a [^>]*itemprop="hiringOrganization"[^>]*>([\s\S]*?)<\/a>/)?.[1]);
		const location = clean(html.match(/<span class="text-gray-600">([^<]+)/)?.[1]) || 'unknown';
		const tags = [...new Set([...html.matchAll(/data-key="([^"]+)"/g)].map(m=>clean(m[1])))];
		if (!url || !published || !/^https:\/\/www\.arbeitnow\.com\/jobs\/companies\/[\w%-]+\/[\w%-]+$/.test(url) ||
			!title || !company || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(published))
			throw Error('Invalid listing card');
		const featured = /title="Featured Job"/i.test(html);
		const tech = /software|developer|entwickl|programmier|engineer|frontend|backend|full.?stack|dev.?ops|cloud|platform|infrastrukt|kubernetes|informatik|\b(it|sre|java|python|golang|typescript|react|vue|nodejs|kafka|database|data|linux|angular|web|spring)\b|\.net|c#|\bGo\b/.test((title+' '+tags.join(' ')).toLowerCase()) || /\bGo\b/.test(title);
		const unrelated = /sales|marketing|accountant|buchhalt|nurse|pflege|vertrieb|people partner|recruit|personalreferent|customer success|logistik|mechaniker|kaufmann|trader|praktikum im bereich personal|gastronomie|copywriter|account executive|social media|paid social|legal counsel|founder (associate|in residence)|investment controlling|regulatory coordinator|klimaanlagen|\bseo\b/i.test(title);
		return {url,title,company,location,tags,published,featured,candidate:tech || !unrelated};
	});
	const regular = cards.filter(c=>!c.featured);
	if (!regular.length || (cards.length < 2 && !scan.pages.length)) throw Error('Empty listing page');
	const signature = regular.map(c=>c.url).join('|');
	if (scan.pages.includes(signature)) throw Error('Repeated page');
	const page = scan.pages.length+1;
	const next = (input.links ?? []).find(h=>new RegExp('[?&]page='+(page+1)+'(&|$)').test(h));
	if (next && !/^https:\/\/www\.arbeitnow\.com\/?\?(?:sort_by=newest&date_posted=all&)?page=\d+$/.test(next))
		throw Error('Unexpected next link');
	const done = !scan.checkpoint || regular.some(c=>scan.checkpoint?.includes(c.url)) || !next;
	return {lease:scan.lease,checkpoint:scan.checkpoint,cutoff:scan.cutoff ?? regular.map(c=>c.published).sort().at(-1),
		head:scan.head ?? regular.slice(0,6).map(c=>c.url), pages:[...scan.pages,signature],
		url:done ? null : next, cards};
}

/**
 * @param {{card:object}} job
 * @param {string} description
 * @param {{evaluationPrompt:string[], preferences:object, candidate:object}} profile
 */
export function buildRequest(job, description, profile) {
	if (typeof description !== 'string' || description.trim().length<80) throw Error('Missing description');
	/** @type {Record<string, {type:string, minimum?:number, maximum?:number}>} */
	const fields = {score:{type:'integer',minimum:0,maximum:100}};
	for (const key of ['reason','remote','language','skills','blockers']) fields[key]={type:'string'};
	const text = description.replace(/\s+/g,' ');
	const body = text.length>11000 ? text.slice(0,7200)+' […] '+text.slice(-3800) : text;
	return {model:'inkling-2-mini',stream:false,think:false,keep_alive:'15m',
		options:{temperature:0,num_ctx:8192,num_predict:180},
		format:{type:'object',properties:fields,required:Object.keys(fields),additionalProperties:false},
		messages:[{role:'system',content:[...profile.evaluationPrompt,'Use concise phrases. Limit reason to 25 words and each other field to 8 words. Use none for no blockers. Only list skills explicitly in the ad.',
			JSON.stringify(profile.preferences),JSON.stringify(profile.candidate)].join('\n')},
			{role:'user',content:JSON.stringify({listing:job.card,description:body})}]};
}

/**
 * @param {{claim:string}} job
 * @param {{message?:{content:string}, done?:boolean, done_reason?:string, total_duration?:number, prompt_eval_count?:number}} response
 */
export function evaluate(job, response) {
	try {
		if (!response.message) throw Error('Missing evaluation');
		const e = JSON.parse(response.message.content);
		if (!response.done || response.done_reason==='length' || !Number.isInteger(e.score) || e.score<0 || e.score>100 ||
			!['reason','remote','language','skills','blockers'].every(k=>typeof e[k]==='string' && e[k].trim()))
			throw Error('Invalid evaluation');
		return {claim:job.claim, evaluation:{...e,action:e.score>=50?'Notify':'Archive',
			seconds:Math.round(Number(response.total_duration)/1e9),tokens:response.prompt_eval_count}};
	} catch {
		return {claim:job.claim,issue:'Missing detail, unavailable model or invalid response'};
	}
}

/**
 * @param {{warning:string} | {warning?:null, card:{title:string, company:string, location?:string, published?:string, url?:string},
 *   evaluation:{score:number, remote?:string, language?:string, skills?:string, reason?:string, blockers?:string}}} row
 */
export function message(row) {
	if (row.warning != null) return 'Job alerts need attention. '+row.warning;
	const c=row.card, e=row.evaluation;
	const escape = (/** @type {string} */ s)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
	const field = (/** @type {string} */ label, /** @type {string | undefined} */ value)=>{
		const text = value?.replace(/\s+/g,' ').trim().slice(0,400) || 'Unknown';
		return '<b>'+label+'</b>: '+escape(text);
	};
	return [
		field('Match',e.score+'%'),
		field('Title',c.title),
		field('Company',c.company),
		field('Remote',e.remote),
		field('Location',c.location),
		field('Language',e.language),
		'',
		field('Skills',e.skills),
		field('Reason',e.reason),
		field('Blockers',e.blockers),
		'',
		field('Published',c.published),
		'<b>Listing</b>: '+(c.url ? '<a href="'+escape(c.url)+'">View on Arbeitnow</a>' : 'Unknown'),
	].join('\n');
}
