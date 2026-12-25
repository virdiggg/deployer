import { existsSync, readdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { append, run, startJob, type Job } from '../lib/jobs';
import { has } from '../lib/system';
import { hostCmd, hostEnv, hostPath } from '../lib/host';
import { ensureNode, ensurePhp } from '../lib/runtimes';

export interface LaravelBody {
    targetPath: string;
    dbName?: string;
}

/** Set KEY=value di .env. Menangani baris yang dikomentari (Laravel 11+ mengomentari DB_HOST dst). */
export function setEnv(content: string, key: string, value: string): string {
    const re = new RegExp(`^#?\\s*${key}=.*$`, 'm');
    const line = `${key}=${value}`;
    return re.test(content) ? content.replace(re, line) : content.replace(/\n*$/, `\n${line}\n`);
}

const db = () => ({
    user: process.env.DB_USER || 'supersuper',
    pass: process.env.DB_PASS || 'defaultuser',
    host: process.env.DB_HOST || '127.0.0.1',
    port: process.env.DB_PORT || '5432',
});

async function ensureDatabase(job: Job, name: string) {
    const c = db();
    const env = { PGPASSWORD: c.pass };
    const base = ['psql', '-h', c.host, '-p', c.port, '-U', c.user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];

    const check = Bun.spawnSync(hostCmd([...base, '-tAc', `SELECT 1 FROM pg_database WHERE datname = '${name}'`]), {
        env: hostEnv(env),
    });
    if (check.exitCode !== 0) {
        throw new Error(`Tidak bisa konek ke PostgreSQL sebagai "${c.user}": ${check.stderr.toString().trim()}`);
    }
    if (check.stdout.toString().trim() === '1') {
        append(job, `• Database "${name}" sudah ada.\n`);
    } else {
        await run(job, [...base, '-c', `CREATE DATABASE "${name}"`], { env });
    }
}

export const LaravelController = {
    install({ body, set }: { body: LaravelBody; set: { status?: number | string } }) {
        try {
            const targetPath = path.resolve(body.targetPath.trim());
            if (!body.targetPath.trim().startsWith('/')) throw new Error('Path harus absolute (diawali /).');
            if (targetPath === '/') throw new Error('Path tidak boleh root (/).');

            const dbName = (body.dbName?.trim() || path.basename(targetPath)).toLowerCase().replace(/[^a-z0-9_]/g, '_');
            if (!/^[a-z_][a-z0-9_]*$/.test(dbName)) throw new Error(`Nama database tidak valid: "${dbName}"`);

            const c = db();
            const job = startJob('laravel', targetPath, [c.pass], async job => {
                append(job, `Memeriksa path: ${targetPath}\n`);

                await ensurePhp(job);
                await ensureNode(job);

                // mkdir lewat run() supaya folder dimiliki user yang menjalankan composer.
                await run(job, ['mkdir', '-p', targetPath]);
                const isLaravel = existsSync(hostPath(path.join(targetPath, 'artisan')));

                if (!isLaravel) {
                    if (readdirSync(hostPath(targetPath)).length > 0) {
                        throw new Error('Folder tidak kosong dan bukan project Laravel. Gunakan folder kosong.');
                    }
                    append(job, '\nLaravel tidak ditemukan. Menginstall Laravel baru...\n');
                    await run(job, ['composer', 'create-project', 'laravel/laravel', targetPath, '--prefer-dist', '--no-interaction', '--no-progress']);
                } else {
                    append(job, '\nLaravel ditemukan.\n');
                    if (!existsSync(path.join(targetPath, 'vendor'))) {
                        await run(job, ['composer', 'install', '--no-interaction', '--no-progress'], { cwd: targetPath });
                    }
                }

                const envPath = path.join(targetPath, '.env');
                if (!existsSync(hostPath(envPath))) {
                    await run(job, ['cp', path.join(targetPath, '.env.example'), envPath]);
                }

                append(job, '\nMengonfigurasi database ke PostgreSQL...\n');
                let env = await readFile(hostPath(envPath), 'utf8');
                env = setEnv(env, 'DB_CONNECTION', 'pgsql');
                env = setEnv(env, 'DB_HOST', c.host);
                env = setEnv(env, 'DB_PORT', c.port);
                env = setEnv(env, 'DB_DATABASE', dbName);
                env = setEnv(env, 'DB_USERNAME', c.user);
                env = setEnv(env, 'DB_PASSWORD', c.pass);

                if (has('redis-server')) {
                    append(job, 'Redis terdeteksi, mengaktifkan di .env...\n');
                    env = setEnv(env, 'CACHE_STORE', 'redis');
                    env = setEnv(env, 'REDIS_HOST', '127.0.0.1');
                }
                await writeFile(hostPath(envPath), env);

                if (!/^APP_KEY=.+$/m.test(env)) {
                    await run(job, ['php', 'artisan', 'key:generate', '--force'], { cwd: targetPath });
                }
                await run(job, ['php', 'artisan', 'config:clear'], { cwd: targetPath });

                append(job, '\nMenyiapkan database...\n');
                await ensureDatabase(job, dbName);

                append(job, '\nInisialisasi pgroll...\n');
                if (!has('pgroll')) throw new Error('pgroll tidak ditemukan di PATH. Jalankan ulang installer.');
                const pgUrl = `postgres://${encodeURIComponent(c.user)}:${encodeURIComponent(c.pass)}@${c.host}:${c.port}/${dbName}?sslmode=disable`;
                job.secrets.push(encodeURIComponent(c.pass));
                await run(job, ['pgroll', 'init', '--postgres-url', pgUrl]);
            });

            return { success: true, jobId: job.id };
        } catch (err: any) {
            set.status = 400;
            return { success: false, output: err.message };
        }
    },
};
