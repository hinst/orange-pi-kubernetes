//@ts-check
// Build & push Docker images, apply Helm, and deploy the dynamic frontend

import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

/** @param {string} directory */
function requireDirectory(directory) {
	let stats;
	try {
		stats = statSync(directory);
	} catch {
		throw new Error(`Directory not found: ${directory}`);
	}
	if (!stats.isDirectory())
		throw new Error(`Not a directory: ${directory}`);
	return directory;
}

const hinstWebsiteRoot = requireDirectory(path.resolve(repoRoot, '..', 'hinst-website'));
const frontendRoot = requireDirectory(path.join(hinstWebsiteRoot, 'frontend'));
const githubIoRoot = requireDirectory(path.resolve(repoRoot, '..', 'hinst.github.io'));
const prettierServerRoot = requireDirectory(path.resolve(repoRoot, '..', 'prettier-server'));
const webCounterRoot = requireDirectory(path.resolve(repoRoot, '..', 'web-counter'));

// Local Docker registry on the Orange Pi
const registry = '192.168.178.29:5000';

/**
	@param {string} command
	@param {string[]} [args]
	@param {string} [cwd]
	@param {boolean} [capture]
*/
function exec(command, args = [], cwd = repoRoot, capture = false) {
	console.log([command, ...args].join(' '));
	const result = spawnSync(command, args, {
		stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', cwd,
	});
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`Command failed with exit code ${result.status}: ${command}`);
	return result.stdout?.trim() ?? '';
}

+function prepareDockerImages() {
	exec('node', [path.join(hinstWebsiteRoot, 'scripts', 'build-docker.mjs')]);
	exec('node', [path.join(hinstWebsiteRoot, 'scripts', 'push-docker.mjs')]);

	exec('docker', ['build', '-t', `${registry}/hinst/adminer`, '--progress=plain', '--platform=linux/arm64', '.'], path.join(repoRoot, 'adminer'));
	exec('docker', ['push', `${registry}/hinst/adminer`]);

	exec('docker', ['build', '-t', `${registry}/hinst/prettier-server`, '--progress=plain', '--platform=linux/arm64', '.'], prettierServerRoot);
	exec('docker', ['push', `${registry}/hinst/prettier-server`], prettierServerRoot);

	// Build and push the web-counter image from its own repository.
	exec('node', [path.join(webCounterRoot, 'Scripts', 'deploy.mjs')]);
}();

+function deployKubernetes() {
	exec('helmfile', ['apply']);

	// Kubernetes replaces PostgreSQL when Helm changes its pod template.
	exec('kubectl', ['rollout', 'status', 'deployment/postgre-sql', '--namespace=default', '--timeout=300s']);

	// Fresh pods pull :latest. Start two rollouts at a time to limit load on the Pi.
	const batches = [
		{ namespace: 'hinst-website', names: ['hinst-website', 'web-counter'] },
		{ namespace: 'default', names: ['adminer', 'prettier-server'] },
	];
	for (const { namespace, names } of batches) {
		for (const name of names)
			exec('kubectl', ['rollout', 'restart', `deployment/${name}`, `--namespace=${namespace}`]);
		for (const name of names)
			exec('kubectl', ['rollout', 'status', `deployment/${name}`, `--namespace=${namespace}`, '--timeout=300s']);
	}
}();

+function updatePostgresImage() {
	// k3s reports the multi-platform index digest in the PostgreSQL pod's imageID.
	function runningImage() {
		const pods = JSON.parse(exec('kubectl', [
			'get', 'pods', '--namespace=default', '-l', 'app=postgre-sql', '-o', 'json',
		], repoRoot, true));
		const active = pods.items.filter((/** @type {{metadata: {deletionTimestamp?: string}}} */ pod) => !pod.metadata.deletionTimestamp);
		if (active.length !== 1)
			throw new Error('Expected one active PostgreSQL pod');
		const pod = active[0];
		/** @param {{name: string}} c */
		const isPostgres = c => c.name === 'postgre-sql';
		const spec = pod.spec.containers.find(isPostgres);
		const container = pod.status.containerStatuses?.find(isPostgres);
		const digest = container?.imageID?.match(/(?:^|@)(sha256:[a-f0-9]{64})$/)?.[1];
		if (!spec?.image || !container?.ready || !digest)
			throw new Error('Cannot determine the ready PostgreSQL container image');
		return { image: spec.image, policy: spec.imagePullPolicy, digest };
	}

	const { image, policy, digest: current } = runningImage();
	const latest = exec('docker', [
		'buildx', 'imagetools', 'inspect', image, '--format', '{{.Manifest.Digest}}',
	], repoRoot, true);
	if (!/^sha256:[a-f0-9]{64}$/.test(latest))
		throw new Error(`Invalid registry digest for ${image}: ${latest}`);
	if (current === latest) {
		console.log(`${image} is up to date, skipping restart`);
		return;
	}

	if (policy !== 'Always')
		throw new Error(`Updating ${image} requires imagePullPolicy: Always`);
	console.log(`Updating ${image} from ${current} to ${latest}`);
	exec('kubectl', ['rollout', 'restart', 'deployment/postgre-sql', '--namespace=default']);
	exec('kubectl', ['rollout', 'status', 'deployment/postgre-sql', '--namespace=default', '--timeout=300s']);
	const updated = runningImage().digest;
	if (updated !== latest)
		throw new Error(`Expected ${image} at ${latest} after restart, found ${updated}`);
}();

+function deployDynamicFrontend() {
	exec('git', ['pull', '--ff-only'], githubIoRoot);
	exec('node', [path.join(frontendRoot, 'scripts', 'deploy-github-io.mjs')], frontendRoot);

	// Commit and push if anything changed
	const status = exec('git', ['status', '--porcelain', '--', 'dynamic'], githubIoRoot, true);
	if (status.length > 0) {
		exec('git', ['add', 'dynamic'], githubIoRoot);
		exec('git', ['commit', '-m', 'Update dynamic frontend build'], githubIoRoot);
		exec('git', ['push'], githubIoRoot);
	} else
		console.log('hinst.github.io unchanged, skipping commit/push');
}();
