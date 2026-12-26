'use strict';

const { isMainThread } = require('node:worker_threads');

if (isMainThread) {
	const collect = globalThis.gc;
	if (typeof collect !== 'function') throw new Error('Scheduled GC requires --expose-gc');

	let first = true;
	setInterval(() => {
		collect();
	}, 60_000).unref();
}
