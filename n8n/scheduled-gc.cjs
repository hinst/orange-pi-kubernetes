'use strict';

const { isMainThread } = require('node:worker_threads');

if (isMainThread) {
	const collect = globalThis.gc;
	if (typeof collect !== 'function') throw new Error('Scheduled GC requires --expose-gc');

	let first = true;
	setInterval(() => {
		collect();
		if (first) {
			first = false;
			console.info('First scheduled GC completed');
		}
	}, 60_000).unref();
}
