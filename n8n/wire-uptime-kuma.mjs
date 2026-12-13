//@ts-check
// Wires Uptime Kuma to the n8n watchdog: adds a Webhook notification pointing
// at the n8n production webhook and attaches it to all monitors.
//
// Usage: KUMA_PASSWORD=<admin password> node n8n/wire-uptime-kuma.mjs
// (password is only used for the socket.io login, never stored)

import { io } from 'socket.io-client';

const kumaUrl = process.env.KUMA_URL ?? 'http://192.168.178.29:30002';
const webhookUrl = 'http://192.168.178.29:30004/webhook/uptime-kuma';
const notificationName = 'n8n auto-recovery watchdog';
const password = process.env.KUMA_PASSWORD;
if (!password) {
	console.error('Set KUMA_PASSWORD (Uptime Kuma admin password) first.');
	process.exit(1);
}

const socket = io(kumaUrl, { transports: ['websocket', 'polling'] });

/** @param {string} event @param {any[]} args @returns {Promise<any>} */
function emit(event, ...args) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`timeout: ${event}`)), 15000);
		socket.emit(event, ...args, (/** @type {any} */ res) => {
			clearTimeout(timer);
			resolve(res);
		});
	});
}

socket.on('connect', async () => {
	try {
		const login = await emit('login', { username: 'admin', password, token: '' });
		if (!login?.ok) throw new Error('login failed: ' + JSON.stringify(login));
		console.log('Logged in to Uptime Kuma');

		const notificationList = await emit('getNotificationList');
		let notification = notificationList?.find?.((/** @type {any} */ n) => n.name === notificationName);
		if (notification && notification.webhookUrl !== webhookUrl) {
			// URL changed (e.g. Traefik sub-path -> NodePort): recreate the
			// notification; monitor attachments are re-added below.
			console.log('Webhook URL changed, recreating notification:', notification.webhookUrl, '->', webhookUrl);
			await emit('deleteNotification', notification.id);
			notification = null;
		}
		if (!notification) {
			const res = await emit('addNotification', {
				name: notificationName,
				type: 'webhook',
				isDefault: false,
				webhookUrl,
				webhookContentType: 'application/json',
				webhookAdditionalHeaders: '',
			});
			if (!res?.ok) throw new Error('addNotification failed: ' + JSON.stringify(res));
			notification = { id: res.id ?? res.notificationID };
			console.log('Notification added:', notificationName, notification.id);
		} else {
			console.log('Notification already exists:', notification.id);
		}

		const monitors = await emit('getMonitorList');
		for (const monitor of Object.values(monitors ?? {})) {
			const m = /** @type {any} */ (monitor);
			const res = await emit('addMonitorNotification', m.id, notification.id);
			console.log(`Attached to monitor "${m.name}" (${m.id}):`, res?.ok ? 'ok' : JSON.stringify(res));
		}
		console.log('Done. Trigger a monitor failure to test end-to-end.');
		socket.close();
		process.exit(0);
	} catch (e) {
		console.error(e);
		socket.close();
		process.exit(1);
	}
});

socket.on('connect_error', (e) => {
	console.error('connect_error:', e.message);
	process.exit(1);
});
