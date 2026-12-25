//@ts-check
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync,writeFileSync} from 'node:fs';
import {columns,workflows} from './workflows/jobs.mjs';

/** @param {string} user @param {string} input */
function database(user,input) {
	try {
		return execFileSync('kubectl',['-n','default','exec','-i','deploy/postgre-sql','--',
			'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U',user,'-d','n8n'],
			{input,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
	} catch(e) {
		const stderr=e instanceof Error && 'stderr' in e ? e.stderr : 'No database error output';
		throw Error('Job database setup failed: '+String(stderr).replace(/[a-f0-9]{64}/gi,'[redacted]').slice(0,250));
	}
}

/**
 * @param {object} helpers
 * @param {(method:string, route:string, body?:unknown)=>Promise<any>} helpers.api
 * @param {(name:string, type:string, data:object)=>Promise<string>} helpers.credential
 * @param {(file:string)=>string} helpers.read
 */
export async function setupJobs({api,credential,read}) {
	const stage=process.argv.includes('--stage');
	const profile=JSON.parse(read('job-search-profile.key-file.json'));
	if (![profile.preferences?.primary,profile.preferences?.secondary,profile.candidate?.background].every(Boolean)
		|| !Array.isArray(profile.evaluationPrompt) || !profile.evaluationPrompt.length)
		throw Error('Invalid job search profile');
	const chat=read('../telegramBotJobsChatId.key-file.txt');
	const token=read('telegramBotJobsToken.password.txt');
	if (!/^-?\d+$/.test(chat) || !/^\d+:[\w-]+$/.test(token)) throw Error('Invalid jobs bot configuration');
	/** @type {{id:string, name:string, active:boolean}[]} */
	const existing=await api('GET','workflows');
	if (stage && existing.some(w=>w.name==='Jobs · Telegram' && w.active))
		throw Error('Staging requires inactive job delivery');
	const project=database('n8n',"SELECT id FROM project WHERE type='personal';");
	if(!/^[a-zA-Z0-9_-]+$/.test(project)) throw Error('Expected one personal project');
	const path='projects/'+project+'/data-tables';
	const list=await api('GET',path);
	/** @type {{id:string, name:string}[]} */
	const tables=list.data ?? list;
	let table=tables.find(t=>t.name==='Job matches');
	if(!table) table=await api('POST',path,{name:'Job matches',
		columns:columns.map(name=>({name,type:name==='score'?'number':'string'}))});
	if (!table?.id) throw Error('Missing review table ID');
	console.log('Review table',table.id);
	const file='jobsPostgres.password.txt';
	const secret=new URL(file,import.meta.url);
	const hasLogin=database('postgres',"SELECT 1 FROM pg_roles WHERE rolname='n8n_jobs';");
	if(!existsSync(secret)) {
		if(hasLogin) throw Error('Restore '+file+' for the existing n8n_jobs login before publishing');
		writeFileSync(secret,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
	}
	const password=read(file);
	if(!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid job database password format');
	if(!hasLogin)
		database('postgres',"CREATE ROLE n8n_jobs LOGIN PASSWORD '"+password+"';");
	database('n8n',read('jobs.sql'));
	const pg=await credential('Job queue (PostgreSQL)','postgres',{
		host:'postgre-sql',port:5432,database:'n8n',user:'n8n_jobs',password,ssl:'disable',allowUnauthorizedCerts:false});
	const bot=await credential('Job alerts (Telegram)','telegramApi',{accessToken:token});
	for(const flow of workflows({pg,bot,chat,table:table.id,profile,stage})) {
		const matches=existing.filter(w=>w.name===flow.name);
		if(matches.length>1) throw Error('Duplicate '+flow.name);
		const id=matches[0]?.id ?? (await api('POST','workflows',flow)).id;
		const route='workflows/'+id;
		if(matches.length) await api('PATCH',route,flow);
		if(stage && flow.name==='Jobs · Telegram') {console.log('Left inactive',flow.name,id);continue;}
		const {versionId}=await api('GET',route);
		if(!versionId) throw Error('Missing workflow version');
		await api('POST',route+'/activate',{versionId});
		console.log('Published',flow.name,id);
	}
}
