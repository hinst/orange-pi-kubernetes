//@ts-check
// Publish the watchdog to an existing n8n instance. See ../README.md.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const read = (/** @type {string} */ file) => readFileSync(new URL(file, import.meta.url), 'utf8').trim();
const jobs = process.argv.includes('--jobs');
const password = read('owner.password.txt');
const tokenFile = 'telegramBotUptimeToken.password.txt';
const telegram = !jobs && existsSync(new URL(tokenFile, import.meta.url)) ? read(tokenFile) : '';
const namespace = '--namespace=default';

async function publish(/** @type {string} */ base) {
	let cookie = '';

	/** @param {string} method @param {string} route @param {unknown} [body] */
	async function api(method, route, body = undefined) {
		const response = await fetch(base + '/rest/' + route, {
			method,
			headers: { 'Content-Type': 'application/json', cookie },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(30000),
		});
		if (!response.ok) throw new Error(method + ' ' + route + ' failed (HTTP ' + response.status + ')');
		if (route === 'login') {
			cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
			if (!cookie) throw new Error('Login returned no session cookie');
		}
		if (response.status === 204) return;
		const json = await response.json();
		return json.data ?? json;
	}

	await api('POST', 'login', { emailOrLdapLoginId: 'admin@homelab.local', password });
	const credentials = await api('GET', 'credentials');

	/** @param {string} name @param {string} type @param {object} [data] */
	async function credential(name, type, data) {
		const existing = credentials.find((/** @type {any} */ c) => c.name === name && c.type === type);
		if (!data) {
			if (!existing) throw new Error('Missing ' + tokenFile + ' for ' + name);
			return existing.id;
		}
		const body = { name, type, data };
		if (!existing) return (await api('POST', 'credentials', body)).id;
		await api('PATCH', 'credentials/' + existing.id, body);
		return existing.id;
	}

	if (jobs) {
		const { setupJobs } = await import('./jobs.mjs');
		return setupJobs({ api, credential, read });
	}
	const workflow = JSON.parse(read('workflows/auto-recovery-watchdog.json'));
	const telegramId = await credential('Homelab alerts (Telegram)', 'telegramApi',
		telegram ? { accessToken: telegram } : undefined);
	const encoded = execFileSync('kubectl', [
		namespace, 'get', 'secret', 'n8n-restart-token', '-o', 'jsonpath={.data.token}',
	], { encoding: 'utf8' });
	const token = Buffer.from(encoded, 'base64').toString('utf8');
	if (!token) throw new Error('Empty Kubernetes restart token');
	const restartId = await credential('Kubernetes restart (homelab)', 'httpHeaderAuth', {
		name: 'Authorization', value: 'Bearer ' + token,
	});

	for (const { credentials } of workflow.nodes) {
		if (credentials?.telegramApi) credentials.telegramApi.id = telegramId;
		if (credentials?.httpHeaderAuth) credentials.httpHeaderAuth.id = restartId;
	}

	const workflows = await api('GET', 'workflows');
	const existing = workflows.find((/** @type {any} */ w) => w.name === workflow.name);
	const id = existing?.id ?? (await api('POST', 'workflows', workflow)).id;
	const route = 'workflows/' + id;
	if (existing) await api('PATCH', route, workflow);
	const { versionId } = await api('GET', route);
	if (!versionId) throw new Error('Missing workflow version');
	await api('POST', route + '/activate', { versionId });
	console.log('Published', workflow.name, id);
}

// Let kubectl choose an available loopback port and keep the API off the LAN.
const forward = spawn('kubectl', [namespace, 'port-forward', '--address=127.0.0.1', 'svc/n8n', ':5678'],
	{ stdio: ['ignore', 'pipe', 'inherit'] });
const lines = createInterface({ input: forward.stdout });
try {
	const base = await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('Port-forward timed out')), 20000);
		forward.once('error', reject);
		lines.once('close', () => {
			clearTimeout(timer);
			reject(new Error('Port-forward closed before it was ready'));
		});
		lines.on('line', line => {
			const match = line.match(/Forwarding from 127\.0\.0\.1:(\d+)/);
			if (match) {
				clearTimeout(timer);
				resolve('http://127.0.0.1:' + match[1]);
			}
		});
	});
	await publish(base);
} finally {
	lines.close();
	forward.kill();
}
