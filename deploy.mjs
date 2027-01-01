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

/**
	@param {string} command
	@param {string[]} [args]
	@param {string} [cwd]
	@param {'inherit' | 'pipe'} [stdout]
*/
function exec(command, args = [], cwd = repoRoot, stdout = 'inherit') {
	console.log([command, ...args].join(' '));
	const result = spawnSync(command, args, { stdio: ['inherit', stdout, 'inherit'], cwd, encoding: 'utf8' });
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`Command failed with exit code ${result.status}: ${command}`);
	return result.stdout;
}

class Deployment {
	hinstWebsiteRoot = requireDirectory(path.resolve(repoRoot, '..', 'hinst-website'));
	frontendRoot = requireDirectory(path.join(this.hinstWebsiteRoot, 'frontend'));
	githubIoRoot = requireDirectory(path.resolve(repoRoot, '..', 'hinst.github.io'));
	prettierServerRoot = requireDirectory(path.resolve(repoRoot, '..', 'prettier-server'));
	webCounterRoot = requireDirectory(path.resolve(repoRoot, '..', 'web-counter'));

	// Local Docker registry on the Orange Pi
	registry = '192.168.178.29:5000';

	validateKubernetesContext() {
		const context = exec('kubectl', ['config', 'current-context'], repoRoot, 'pipe').trim();
		if (context !== 'orange-pi')
			throw new Error(`Expected Kubernetes context "orange-pi", got "${context}"`);
	}

	prepareDockerImages() {
		exec('node', [path.join(this.hinstWebsiteRoot, 'scripts', 'build-docker.mjs')]);
		exec('node', [path.join(this.hinstWebsiteRoot, 'scripts', 'push-docker.mjs')]);

		exec('docker', ['build', '-t', `${this.registry}/hinst/adminer`, '--progress=plain', '--platform=linux/arm64', '.'], path.join(repoRoot, 'adminer'));
		exec('docker', ['push', `${this.registry}/hinst/adminer`]);

		exec('docker', ['build', '-t', `${this.registry}/hinst/prettier-server`, '--progress=plain', '--platform=linux/arm64', '.'], this.prettierServerRoot);
		exec('docker', ['push', `${this.registry}/hinst/prettier-server`], this.prettierServerRoot);

		// Build and push the web-counter image from its own repository.
		exec('node', [path.join(this.webCounterRoot, 'Scripts', 'deploy.mjs')]);
	}

	deployKubernetes() {
		exec('helmfile', ['apply']);

		// Wait for PostgreSQL to be ready before restarting applications.
		exec('kubectl', ['rollout', 'status', 'deployment/postgre-sql', '--namespace=default', '--timeout=300s']);

		// Fresh pods pull :latest.
		const deployments = [
			{ namespace: 'hinst-website', name: 'hinst-website' },
			{ namespace: 'hinst-website', name: 'web-counter' },
			{ namespace: 'default', name: 'adminer' },
			{ namespace: 'default', name: 'prettier-server' },
		];
		for (const { namespace, name } of deployments) {
			exec('kubectl', ['rollout', 'restart', `deployment/${name}`, `--namespace=${namespace}`]);
			exec('kubectl', ['rollout', 'status', `deployment/${name}`, `--namespace=${namespace}`, '--timeout=300s']);
		}
	}

	deployDynamicFrontend() {
		exec('git', ['pull', '--ff-only'], this.githubIoRoot);
		exec('node', [path.join(this.frontendRoot, 'scripts', 'deploy-github-io.mjs')], this.frontendRoot);

		// Commit and push if anything changed
		const status = spawnSync('git', ['status', '--porcelain', '--', 'dynamic'], { cwd: this.githubIoRoot, encoding: 'utf8' });
		if (status.error) throw status.error;
		if (status.status !== 0)
			throw new Error(`git status failed with exit code ${status.status}`);
		if (status.stdout.trim().length > 0) {
			exec('git', ['add', 'dynamic'], this.githubIoRoot);
			exec('git', ['commit', '-m', 'Update dynamic frontend build'], this.githubIoRoot);
			exec('git', ['push'], this.githubIoRoot);
		} else
			console.log('hinst.github.io unchanged, skipping commit/push');
	}
}

// Every public instance method is a deployment step, in declaration order.
const deployment = new Deployment();
for (const name of Object.getOwnPropertyNames(Deployment.prototype)) {
	if (name === 'constructor') continue;
	const method = Object.getOwnPropertyDescriptor(Deployment.prototype, name)?.value;
	if (typeof method === 'function')
		method.call(deployment);
}
