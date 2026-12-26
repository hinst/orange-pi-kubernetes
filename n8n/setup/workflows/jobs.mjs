//@ts-check
import {createHash} from 'node:crypto';
import * as sql from './jobs-queries.mjs';
import {parsePage,buildRequest,evaluate,message} from './jobs-code.mjs';

export const columns = ['url','title','company','location','published','score','action','reason','remote','language','skills','blockers'];
/**
 * @typedef {{id:string, name:string}} Credential
 * @typedef {{credentials?:Record<string, Credential>, onError?:string}} NodeOptions
 * @typedef {NodeOptions & {name:string, type:string, typeVersion:number, id?:string, position?:number[],
 *   parameters:Record<string, unknown> & {jsCode?:string, rule?:{interval:{field:string, secondsInterval?:number, minutesInterval?:number}[]}}}} WorkflowNode
 */

/** @param {{pg:string, bot:string, chat:string, table:string, profile:object, stage?:boolean}} options */
export function workflows({pg,bot,chat,table,profile,stage=false}) {
	const db={postgres:{id:pg,name:'Job queue (PostgreSQL)'}};
	/**
	 * @param {string} name
	 * @param {string} type
	 * @param {number} typeVersion
	 * @param {WorkflowNode['parameters']} parameters
	 * @param {NodeOptions} [extra]
	 * @returns {WorkflowNode}
	 */
	const node=(name,type,typeVersion,parameters,extra={})=>({
		name,type:'n8n-nodes-base.'+type,typeVersion,parameters,...extra});
	/** @param {string} name @param {string} query */
	const query=(name,query,parameter=false)=>node(name,'postgres',2.6,{
		operation:'executeQuery',query,options:parameter?{queryReplacement:'={{ [JSON.stringify($json)] }}'}:{}
	},{credentials:db});
	/** @param {string} name @param {string} jsCode */
	const code=(name,jsCode)=>node(name,'code',2,{jsCode});
	/** @param {number} minutes */
	const trigger=minutes=>node('Schedule','scheduleTrigger',1.2,{rule:{interval:[
		stage && minutes===1?{field:'seconds',secondsInterval:15}:{field:'minutes',minutesInterval:minutes}
	]}});
	/** @param {string} name @param {string} url */
	const get=(name,url)=>node(name,'httpRequest',4.2,{url,options:{timeout:30000,
		redirect:{redirect:{followRedirects:false}},
		response:{response:{fullResponse:true,neverError:true,responseFormat:'text'}}}},{onError:'continueRegularOutput'});
	/** @param {string} name @param {object[]} values */
	const html=(name,values)=>node(name,'html',1.2,{operation:'extractHtmlContent',sourceData:'json',dataPropertyName:'data',
		extractionValues:{values},options:{trimValues:true,cleanUpText:false}},{onError:'continueRegularOutput'});
	/** @param {string} name @param {string} leftValue */
	const branch=(name,leftValue)=>node(name,'if',2.2,{conditions:{options:{version:2,typeValidation:'strict'},
		conditions:[{id:'condition',leftValue,operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'},options:{}});
	/** @param {string} name @param {WorkflowNode[]} nodes @param {Record<string,string[]>} [edges] */
	function flow(name,nodes,edges={}) {
		/** @type {Record<string, {main:{node:string, type:string, index:number}[][]}>} */
		const connections={};
		nodes.forEach((n,i)=>{
			n.position=[220*i,0];
			n.id=createHash('sha256').update(name+n.name).digest('hex').slice(0,32);
			const targets=edges[n.name] ?? (nodes[i+1]?[nodes[i+1].name]:[]);
			if(targets.length) connections[n.name]={main:targets.map(target=>[{node:target,type:'main',index:0}])};
		});
		return {name:'Jobs · '+name,nodes,connections,settings:{executionOrder:'v1',timezone:'Europe/Berlin',
			saveDataSuccessExecution:'none',saveDataErrorExecution:'none',saveManualExecutions:false}};
	}
	const retry=`const after=res.headers?.['retry-after'];
		const delay=Number(after) || Math.max(0,Math.ceil((Date.parse(after)-Date.now())/1000)) || 0;`;
	const discovery=flow('Discovery',[
		trigger(5), query('Start scan',sql.start),
		code('Next page',`if (!$json.scan?.url) return [];
			if ($json.scan.pages.length) await new Promise(resolve=>setTimeout(resolve,4000));
			return [{json:$json}];`),
		get('Listings','={{ $json.scan.url }}'),
		html('Extract cards',[{key:'cards',cssSelector:'li[data-slug]',returnValue:'html',returnArray:true},
			{key:'links',cssSelector:'a[href*="page="]',returnValue:'attribute',attribute:'href',returnArray:true}]),
		code('Validate listings',`${parsePage}
			const scan=$('Next page').first(0,$runIndex).json.scan;
			const res=$('Listings').first(0,$runIndex).json;
			${retry}
			try {
				if (res.statusCode!==200) throw Error('HTTP failure');
				return [{json:parsePage($json,scan)}];
			} catch {return [{json:{lease:scan.lease,delay,failed:true}}]}`),
		branch('Valid page','={{ !$json.failed }}'),query('Store page',sql.save,true),
		query('Back off',sql.failScan,true)
	],{'Valid page':['Store page','Back off'],'Store page':['Next page']});
	const worker=flow('Evaluation',[
		trigger(1),query('Claim job',sql.claim),
		get('Vacancy','={{ $json.card.url }}'),
		html('Read description',[{key:'description',cssSelector:'[itemprop="description"]',returnValue:'text',skipSelectors:'script,style,noscript'}]),
		code('Prepare request',`${buildRequest}
			const job=$('Claim job').first().json;
			const res=$('Vacancy').first().json;
			${retry}
			try {
				if(res.statusCode!==200) throw Error('HTTP failure');
				return [{json:buildRequest(job,$json.description,${JSON.stringify(profile)})}];
			} catch {return [{json:{claim:job.claim,issue:'Missing vacancy description',delay}}]}`),
		branch('Have description','={{ !$json.issue }}'),
		node('Local Ollama','httpRequest',4.2,{method:'POST',url:'http://192.168.178.26:11434/api/chat',
			sendBody:true,specifyBody:'json',jsonBody:'={{ $json }}',options:{timeout:sql.ollamaTimeoutMinutes*60000,redirect:{redirect:{followRedirects:false}}}},
			{onError:'continueRegularOutput'}),
		code('Validate score',`${evaluate}
			return [{json:evaluate($('Claim job').first().json,$json)}];`),
		query('Save evaluation',sql.finish,true)
	],{'Have description':['Local Ollama','Save evaluation']});
	const review=flow('Review table',[
		trigger(1),query('New results',sql.results),
		node('Job matches','dataTable',1,{resource:'row',operation:'upsert',dataTableId:{__rl:true,mode:'list',value:table,cachedResultName:'Job matches'},
			filters:{conditions:[{keyName:'url',condition:'eq',keyValue:'={{ $json.url }}'}]},
			columns:{mappingMode:'autoMapInputData',value:{},schema:[]},options:{}}),
		query('Mark visible','UPDATE job_alerts.vacancy SET synced=true WHERE url=($1::jsonb->>\'url\')',true)
	]);
	const delivery=flow('Telegram',[
		trigger(1),query('Outbox',sql.send),
		code('Format alert',`${message}
			return [{json:{text:message($json)}}];`),
		node('Jobs bot','telegram',1.2,{resource:'message',operation:'sendMessage',chatId:chat,text:'={{ $json.text }}',
			additionalFields:{parse_mode:'HTML',disable_web_page_preview:true,appendAttribution:false}},
			{credentials:{telegramApi:{id:bot,name:'Job alerts (Telegram)'}},onError:'continueRegularOutput'}),
		code('Check receipt',`const claim=$('Outbox').first().json.claim;
			const id=$json.result?.message_id ?? $json.message_id;
			const retry=/bad request|too many requests|forbidden|unauthorized|ECONNREFUSED|ENOTFOUND/i.test(JSON.stringify($json.error));
			return [{json:{claim,id,retry}}];`),
		query('Record receipt',sql.receipt,true)
	]);
	return [discovery,worker,review,delivery];
}
