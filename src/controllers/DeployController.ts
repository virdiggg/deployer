import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { append, run, startJob, type Job } from '../lib/jobs';
import { SUDO, has } from '../lib/system';
import { IN_CONTAINER, giveToHostUser, hostPath } from '../lib/host';
import { ensureContainerEngine, ensureNginx, ensureNode, ensurePhp, ensurePython, ensureRedis } from '../lib/runtimes';

/** Path di host. Wajib di-set (DEPLOY_ROOT) kalau jalan di container. */
export const DEPLOY_ROOT = process.env.DEPLOY_ROOT || path.resolve(import.meta.dir, '../../deployments');
if (IN_CONTAINER && !process.env.DEPLOY_ROOT) {
    console.error('DEPLOY_ROOT wajib di-set saat jalan di container (path folder deployments di host).');
    process.exit(1);
}

/** mkdir -p di host; folder baru diserahkan ke HOST_USER. */
async function mkdirp(dir: string) {
    const created = await mkdir(hostPath(dir), { recursive: true });
    if (created) {
        // `created` = folder pertama yang baru dibuat (path versi proses ini).
        const first = IN_CONTAINER ? created.replace(/^\/proc\/1\/root/, '') : created;
        for (let d = dir; d.length >= first.length; d = path.dirname(d)) await giveToHostUser(d);
    }
}

export interface DeployBody {
    repoUrl: string;
    branch: string;
    username?: string;
    token?: string;
    runtimes: string[];
    bashScript?: string;
    appPort?: number;
    domain?: string;
}

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
const SAFE_BRANCH = /^[A-Za-z0-9._\/-]+$/;
const SAFE_DOMAIN = /^[A-Za-z0-9.-]+$/;

function parseRepoName(repoUrl: string): string {
    const name = repoUrl.replace(/\/+$/, '').split('/').pop()?.replace(/\.git$/, '') ?? '';
    if (!SAFE_NAME.test(name) || name.startsWith('.')) throw new Error(`Nama repository tidak valid: "${name}"`);
    return name;
}

async function syncRepo(job: Job, b: DeployBody, repoPath: string) {
    // Kredensial dikirim lewat header (bukan di URL) supaya token tidak tersimpan di .git/config.
    const auth: string[] = [];
    if (b.token) {
        const basic = Buffer.from(`${b.username || 'x-access-token'}:${b.token}`).toString('base64');
        job.secrets.push(basic);
        auth.push('-c', `http.extraHeader=Authorization: Basic ${basic}`);
    }

    if (existsSync(hostPath(path.join(repoPath, '.git')))) {
        append(job, `\n=== Update repository (${b.branch}) ===\n`);
        await run(job, ['git', 'remote', 'set-url', 'origin', b.repoUrl], { cwd: repoPath });
        await run(job, ['git', ...auth, 'fetch', '--prune', 'origin', b.branch], { cwd: repoPath });
        await run(job, ['git', 'checkout', '-B', b.branch, `origin/${b.branch}`], { cwd: repoPath });
        await run(job, ['git', 'reset', '--hard', `origin/${b.branch}`], { cwd: repoPath });
    } else {
        append(job, `\n=== Clone repository (${b.branch}) ===\n`);
        if (existsSync(hostPath(repoPath))) await rm(hostPath(repoPath), { recursive: true, force: true });
        await run(job, ['git', ...auth, 'clone', '--branch', b.branch, b.repoUrl, repoPath]);
    }
    await run(job, ['git', 'log', '-1', '--oneline'], { cwd: repoPath });
}

async function runUserScript(job: Job, script: string, repoPath: string, env: Record<string, string>) {
    if (!script.trim()) return append(job, '\n(Tidak ada post-deployment script)\n');
    append(job, '\n=== Menjalankan post-deployment script ===\n');
    const scriptDir = path.join(DEPLOY_ROOT, '.scripts');
    await mkdirp(scriptDir);
    const file = path.join(scriptDir, `${job.id}.sh`);
    await writeFile(hostPath(file), script.replace(/\r\n/g, '\n'), { mode: 0o700 });
    await giveToHostUser(file);
    try {
        await run(job, ['bash', file], { cwd: repoPath, env });
    } finally {
        await rm(hostPath(file), { force: true });
    }
}

async function deployFrankenPhp(job: Job, engine: string, repoName: string, repoPath: string, port: number) {
    append(job, `\n=== Build & jalankan FrankenPHP (${engine}) ===\n`);
    if (!existsSync(hostPath(path.join(repoPath, 'composer.json')))) {
        throw new Error('FrankenPHP dipilih tapi composer.json tidak ditemukan di repository.');
    }

    const dockerDir = path.join(DEPLOY_ROOT, '.docker', repoName);
    await mkdirp(dockerDir);
    const dockerfile = path.join(dockerDir, 'Dockerfile');
    const ignorefile = `${dockerfile}.dockerignore`;

    // Nama image lengkap (docker.io/...) supaya podman tidak menolak short-name tanpa TTY.
    await writeFile(hostPath(dockerfile), `FROM docker.io/dunglas/frankenphp:php8.3
RUN install-php-extensions pcntl bcmath intl zip gd opcache redis pdo_pgsql pdo_mysql
COPY --from=docker.io/library/composer:2 /usr/bin/composer /usr/bin/composer
WORKDIR /app
COPY . /app
RUN composer install --no-dev --optimize-autoloader --no-interaction --no-progress
CMD ["frankenphp", "php-server", "--root", "public/", "--listen", ":${port}"]
`);
    // BuildKit membaca <Dockerfile>.dockerignore di sebelah Dockerfile; podman lewat --ignorefile.
    await writeFile(hostPath(ignorefile), ['.git', 'node_modules', 'vendor', '.env', 'storage/logs/*'].join('\n') + '\n');

    const image = `deployer/${repoName.toLowerCase()}:latest`;
    const container = `deployer-${repoName.toLowerCase()}`;

    const build = [engine, 'build', '-t', image, '-f', dockerfile];
    if (engine === 'podman') build.push('--ignorefile', ignorefile);
    await run(job, [...SUDO, ...build, repoPath], { env: { DOCKER_BUILDKIT: '1' } });
    await run(job, [...SUDO, engine, 'rm', '-f', container], { allowFail: true });

    // --network host: app di container bisa akses PostgreSQL/Redis di 127.0.0.1 milik host.
    // Podman: --restart always + podman-restart.service supaya hidup lagi setelah reboot.
    const restart = engine === 'podman' ? 'always' : 'unless-stopped';
    const args = [engine, 'run', '-d', '--name', container, '--restart', restart, '--network', 'host'];
    // :z = relabel SELinux (Fedora/RHEL); diabaikan kalau SELinux tidak aktif.
    if (existsSync(hostPath(path.join(repoPath, '.env')))) args.push('-v', `${path.join(repoPath, '.env')}:/app/.env:ro,z`);
    if (existsSync(hostPath(path.join(repoPath, 'storage')))) args.push('-v', `${path.join(repoPath, 'storage')}:/app/storage:z`);
    args.push(image);

    await run(job, [...SUDO, ...args]);
    append(job, `FrankenPHP berjalan di container "${container}" → http://127.0.0.1:${port}\n`);
}

async function configureNginx(job: Job, repoName: string, domain: string, port: number) {
    append(job, '\n=== Konfigurasi Nginx (reverse proxy) ===\n');
    const conf = `server {
    listen 80;
    server_name ${domain};
    client_max_body_size 100M;

    location / {
        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
`;
    const tmp = path.join(DEPLOY_ROOT, '.docker', `${repoName}.nginx.conf`);
    await mkdirp(path.dirname(tmp));
    await writeFile(hostPath(tmp), conf);

    const target = `/etc/nginx/conf.d/deployer-${repoName}.conf`;
    await run(job, [...SUDO, 'install', '-m', '644', tmp, target]);
    await rm(hostPath(tmp), { force: true });

    // SELinux (RHEL/Fedora) memblok nginx melakukan proxy secara default.
    if (has('setsebool')) await run(job, [...SUDO, 'setsebool', '-P', 'httpd_can_network_connect', '1'], { allowFail: true });

    await run(job, [...SUDO, 'nginx', '-t']);
    await run(job, [...SUDO, 'systemctl', 'reload', 'nginx']);
    append(job, `Nginx: http://${domain} → 127.0.0.1:${port} (${target})\n`);
}

export const DeployController = {
    handleDeploy({ body, set }: { body: DeployBody; set: { status?: number | string } }) {
        try {
            const repoUrl = body.repoUrl.trim();
            const branch = (body.branch || 'main').trim();
            const runtimes = body.runtimes ?? [];
            const port = body.appPort ?? 8000;
            const domain = (body.domain ?? '').trim();

            if (!/^https:\/\//.test(repoUrl)) throw new Error('Repository URL harus diawali https://');
            if (!SAFE_BRANCH.test(branch) || branch.startsWith('-')) throw new Error('Nama branch tidak valid.');
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port aplikasi tidak valid.');
            if (runtimes.includes('nginx') && !SAFE_DOMAIN.test(domain)) {
                throw new Error('Nginx dipilih: isi domain yang valid (mis. app.example.com).');
            }

            const repoName = parseRepoName(repoUrl);
            const repoPath = path.join(DEPLOY_ROOT, repoName);
            const b: DeployBody = { ...body, repoUrl, branch };

            const job = startJob('deploy', repoName, [body.token ?? ''], async job => {
                append(job, `--- Deploy ${repoName} (${branch}) | ID: ${job.id} ---\n`);
                append(job, `Lokasi: ${repoPath}\n`);
                await mkdirp(DEPLOY_ROOT);

                append(job, '\n=== Menyiapkan runtime ===\n');
                if (runtimes.includes('npm')) await ensureNode(job);
                if (runtimes.includes('python')) await ensurePython(job);
                if (runtimes.includes('laravel')) {
                    await ensurePhp(job);
                    await ensureNode(job);
                }
                if (runtimes.includes('redis')) await ensureRedis(job);
                const engine = runtimes.includes('frankenphp') ? await ensureContainerEngine(job) : '';
                if (runtimes.includes('nginx')) await ensureNginx(job);

                await syncRepo(job, b, repoPath);

                await runUserScript(job, body.bashScript ?? '', repoPath, {
                    APP_NAME: repoName,
                    APP_DIR: repoPath,
                    APP_PORT: String(port),
                    APP_DOMAIN: domain,
                    BRANCH: branch,
                    DEPLOY_ID: job.id,
                });

                if (runtimes.includes('frankenphp')) await deployFrankenPhp(job, engine, repoName, repoPath, port);
                if (runtimes.includes('nginx')) await configureNginx(job, repoName, domain, port);
            });

            return { success: true, jobId: job.id };
        } catch (err: any) {
            set.status = 400;
            return { success: false, output: err.message };
        }
    },
};
