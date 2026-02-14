import { $ } from 'bun';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'path';

export const LaravelController = {
    async install({ body }: { body: any }) {
        const { targetPath } = body;
        const dbConfig = {
            user: 'supersuper',
            pass: 'defaultuser',
            host: '127.0.0.1',
            port: '5432',
            name: 'laravel_db'
        };

        let logs = `Memeriksa path: ${targetPath}\n`;

        try {
            if (!existsSync(targetPath)) {
                await mkdir(targetPath, { recursive: true });
            }

            const isLaravel = existsSync(path.join(targetPath, 'artisan'));

            if (!isLaravel) {
                logs += "Laravel tidak ditemukan. Menginstall Laravel baru...\n";
                await $`composer create-project laravel/laravel ${targetPath} --prefer-dist`.quiet();
                logs += "Laravel berhasil diinstall.\n";
            } else {
                logs += "Laravel ditemukan.\n";
            }

            const envPath = path.join(targetPath, '.env');
            if (!existsSync(envPath)) {
                await $`cp ${path.join(targetPath, '.env.example')} ${envPath}`;
                await $`cd ${targetPath} && php artisan key:generate`;
            }

            let envContent = readFileSync(envPath, 'utf8');

            logs += "Mengonfigurasi Database ke PostgreSQL...\n";
            envContent = envContent.replace(/DB_CONNECTION=.*/g, 'DB_CONNECTION=pgsql');
            envContent = envContent.replace(/DB_HOST=.*/g, `DB_HOST=${dbConfig.host}`);
            envContent = envContent.replace(/DB_PORT=.*/g, `DB_PORT=${dbConfig.port}`);
            envContent = envContent.replace(/DB_DATABASE=.*/g, `DB_DATABASE=${dbConfig.name}`);
            envContent = envContent.replace(/DB_USERNAME=.*/g, `DB_USERNAME=${dbConfig.user}`);
            envContent = envContent.replace(/DB_PASSWORD=.*/g, `DB_PASSWORD=${dbConfig.pass}`);

            const hasRedis = (await $`command -v redis-server`.quiet()).exitCode === 0;
            if (hasRedis) {
                logs += "Redis terdeteksi, mengaktifkan di .env...\n";
                envContent = envContent.replace(/CACHE_STORE=.*/g, 'CACHE_STORE=redis');
                envContent = envContent.replace(/REDIS_HOST=.*/g, 'REDIS_HOST=127.0.0.1');
            }

            await writeFile(envPath, envContent);

            logs += "Inisialisasi pgroll...\n";
            const pgUrl = `postgres://${dbConfig.user}:${dbConfig.pass}@${dbConfig.host}:${dbConfig.port}/${dbConfig.name}`;

            await $`sudo -u postgres psql -c "CREATE DATABASE ${dbConfig.name};"`.quiet().catch(() => { });

            const pgrollResult = await $`pgroll init --postgres-url ${pgUrl}`.text();
            logs += `pgroll: ${pgrollResult}\n`;

            return { success: true, output: logs };
        } catch (err: any) {
            return { success: false, output: logs + "\nERROR: " + err.message };
        }
    }
};