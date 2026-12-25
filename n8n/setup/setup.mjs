//@ts-check
// Idempotent setup of the n8n instance after `helmfile apply`:
//   1. Generates local secret files if missing (encryption key, owner password)
//   2. Creates the n8n owner account
//   3. Stores the Kubernetes restart token + optional Telegram bot token as
//      n8n Credentials
//   4. Imports/updates the watchdog workflow and activates it
//
// Usage: node n8n/setup/setup.mjs
// Telegram alerts: put the bot token into n8n/setup/telegramBotToken.password.txt and the
// chat id into n8n/telegramBotChatId.txt, then re-run this script.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
// Chart root: where Helm reads encryptionKey.password.txt / telegramBotChatId.txt from.
const chartRoot = path.dirname(scriptRoot);
// REST access goes through a port-forward so setup works regardless of
// NodePort/firewall state. n8n 2.x serves REST at the root.
const localPort = 15678;
const base = `http://127.0.0.1:${localPort}`;
const ownerEmail = 'admin@homelab.local';

/** @param {string} name @param {number} bytes */
function ensureSecretFile(name, bytes) {
	const file = path.join(chartRoot, name);
	if (!existsSync(file)) {
		writeFileSync(file, crypto.randomBytes(bytes).toString('hex') + '\n');
		console.log(`Generated ${name}`);
	}
	return readFileSync(file, 'utf8').trim();
}

// n8n password policy: >= 8 chars, at least 1 uppercase letter and 1 number
function ensureOwnerPassword() {
	const file = path.join(scriptRoot, 'owner.password.txt');
	if (!existsSync(file)) {
		writeFileSync(file, 'A1' + crypto.randomBytes(18).toString('hex') + '\n');
		console.log('Generated owner.password.txt');
	}
	return readFileSync(file, 'utf8').trim();
}

/** @param {string[]} args */
function kubectl(args) {
	const r = spawnSync('kubectl', args, { encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`kubectl ${args.join(' ')} failed: ${r.stderr}`);
	return r.stdout.trim();
}

const encryptionKey = ensureSecretFile('encryptionKey.password.txt', 32);
const ownerPassword = ensureOwnerPassword();

console.log('Waiting for n8n rollout...');
kubectl(['rollout', 'status', 'deployment/n8n', '--namespace=default', '--timeout=600s']);

// kubectl port-forward svc/n8n 15678:5678 (background, killed on exit)
const portForward = spawn('kubectl', ['port-forward', 'svc/n8n', `${localPort}:5678`, '--namespace=default'], { stdio: ['ignore', 'pipe', 'pipe'] });
process.on('exit', () => portForward.kill());
await new Promise((resolve, reject) => {
	const timer = setTimeout(() => reject(new Error('port-forward did not become ready')), 20000);
	portForward.stdout.on('data', (d) => {
		if (String(d).includes('Forwarding from')) { clearTimeout(timer); resolve(undefined); }
	});
	portForward.on('exit', (code) => reject(new Error(`port-forward exited early (${code})`)));
});
console.log(`Port-forward ready on 127.0.0.1:${localPort}`);

// Readiness (/healthz) passes before the REST API is mounted; poll for it.
for (let i = 0; i < 60; i++) {
	const r = await fetch(`${base}/rest/settings`).catch(() => null);
	if (r && r.status === 200) break;
	await sleep(3000);
}
console.log('REST API ready');

/** @type {string} */
let cookie = '';

/** @param {string} method @param {string} route @param {unknown} [body] */
async function api(method, route, body) {
	const res = await fetch(base + route, {
		method,
		headers: {
			'Content-Type': 'application/json',
			...(cookie ? { cookie } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json;
	try { json = JSON.parse(text); } catch { json = text; }
	return { status: res.status, json, headers: res.headers };
}

// ---- 1. Owner account -------------------------------------------------------
{
	const r = await api('POST', '/rest/owner/setup', {
		email: ownerEmail,
		firstName: 'Homelab',
		lastName: 'Admin',
		password: ownerPassword,
	});
	if (r.status === 200) console.log('Owner account created:', ownerEmail);
	else console.log('Owner setup skipped (already exists?):', r.status, JSON.stringify(r.json).slice(0, 200));
}

// ---- 2. Login ---------------------------------------------------------------
{
	const r = await api('POST', '/rest/login', { emailOrLdapLoginId: ownerEmail, password: ownerPassword });
	if (r.status !== 200) throw new Error(`Login failed: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
	cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
	console.log('Logged in to n8n REST API');
}

/** @param {string} name @param {string} type @param {Record<string, unknown>} data */
async function ensureCredential(name, type, data) {
	const list = await api('GET', '/rest/credentials');
	/** @type {any[]} */
	const items = list.json?.data ?? list.json ?? [];
	const existing = items.find((c) => c.name === name && c.type === type);
	if (existing) {
		const r = await api('PATCH', `/rest/credentials/${existing.id}`, { name, type, data });
		if (r.status !== 200) throw new Error(`Update credential ${name} failed: ${JSON.stringify(r.json).slice(0, 300)}`);
		console.log(`Credential updated: ${name} (${existing.id})`);
		return existing.id;
	}
	const r = await api('POST', '/rest/credentials', { name, type, data });
	if (r.status !== 200) throw new Error(`Create credential ${name} failed: ${JSON.stringify(r.json).slice(0, 300)}`);
	const id = r.json?.data?.id ?? r.json?.id;
	console.log(`Credential created: ${name} (${id})`);
	return id;
}

// ---- 3. Credentials ---------------------------------------------------------
const k8sToken = Buffer.from(
	kubectl(['get', 'secret', 'n8n-restart-token', '--namespace=default', '-o', 'jsonpath={.data.token}']),
	'base64',
).toString('utf8');
const k8sCredentialId = await ensureCredential('Kubernetes restart (homelab)', 'httpHeaderAuth', {
	name: 'Authorization',
	value: `Bearer ${k8sToken}`,
});

let telegramCredentialId = '';
const telegramTokenFile = path.join(scriptRoot, 'telegramBotToken.password.txt');
if (existsSync(telegramTokenFile)) {
	telegramCredentialId = await ensureCredential('Homelab alerts (Telegram)', 'telegramApi', {
		accessToken: readFileSync(telegramTokenFile, 'utf8').trim(),
	});
} else {
	console.log('NOTE: n8n/setup/telegramBotToken.password.txt not found - Telegram alert nodes will have no credential yet.');
}

// ---- 4. Workflow ------------------------------------------------------------
const workflow = JSON.parse(readFileSync(path.join(scriptRoot, 'workflows', 'auto-recovery-watchdog.json'), 'utf8'));
for (const node of workflow.nodes) {
	if (node.credentials?.httpHeaderAuth) node.credentials.httpHeaderAuth.id = k8sCredentialId;
	if (node.credentials?.telegramApi && telegramCredentialId) node.credentials.telegramApi.id = telegramCredentialId;
}

const list = await api('GET', '/rest/workflows');
/** @type {any[]} */
const workflows = list.json?.data ?? list.json ?? [];
const existing = workflows.find((w) => w.name === workflow.name);
let workflowId;
if (existing) {
	const r = await api('PATCH', `/rest/workflows/${existing.id}`, workflow);
	if (r.status !== 200) throw new Error(`Update workflow failed: ${JSON.stringify(r.json).slice(0, 300)}`);
	workflowId = existing.id;
	console.log('Workflow updated:', workflowId);
} else {
	const r = await api('POST', '/rest/workflows', workflow);
	if (r.status !== 200) throw new Error(`Import workflow failed: ${JSON.stringify(r.json).slice(0, 300)}`);
	workflowId = r.json?.data?.id ?? r.json?.id;
	console.log('Workflow imported:', workflowId);
}

// Activate: n8n 2.x publishes a specific version via POST /activate {versionId}.
// Publishing fails if any node has configuration issues (e.g. missing credential).
const current = await api('GET', `/rest/workflows/${workflowId}`);
const versionId = current.json?.data?.versionId;
const r = await api('POST', `/rest/workflows/${workflowId}/activate`, { versionId });
if (r.status === 200) {
	console.log('Workflow active ✔');
} else {
	console.log('Workflow NOT activated:', JSON.stringify(r.json).slice(0, 500));
	console.log('Fix the configuration issues above (e.g. add n8n/setup/telegramBotToken.password.txt and re-run), then re-run this script.');
}

console.log('\nDone.');
console.log('  Editor:      http://192.168.178.29:30004/  (LAN-only NodePort)');
console.log('  Owner login: ' + ownerEmail + ' / n8n/setup/owner.password.txt');
console.log('  Webhook URL: http://192.168.178.29:30004/webhook/uptime-kuma');
portForward.kill();
