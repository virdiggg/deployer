import { Elysia, t } from 'elysia';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { DeployController } from './controllers/DeployController';
import { LaravelController } from './controllers/LaravelController';
import { getJob } from './lib/jobs';

const PUBLIC_DIR = path.resolve(import.meta.dir, '../public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const TOKEN = process.env.DEPLOYER_TOKEN || '';

if (!TOKEN) {
    console.error('DEPLOYER_TOKEN belum di-set (lihat file .env). Server menolak jalan tanpa token,');
    console.error('karena endpoint /deploy bisa menjalankan perintah apa pun di server ini.');
    process.exit(1);
}

function authorized(header: string | undefined): boolean {
    const given = Buffer.from((header ?? '').replace(/^Bearer\s+/i, ''));
    const expected = Buffer.from(TOKEN);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

// Icons and the web app manifest: fixed names only, so no path from the request reaches the disk.
const ICONS: Record<string, string> = {
    '/favicon.ico': 'favicon.ico',
    '/favicon.svg': 'favicon.svg',
    '/manifest.webmanifest': 'manifest.webmanifest',
    '/icons/icon-180.png': 'icons/icon-180.png',
    '/icons/icon-192.png': 'icons/icon-192.png',
    '/icons/icon-512.png': 'icons/icon-512.png',
    '/icons/icon-1024.png': 'icons/icon-1024.png',
};

const PUBLIC_PAGES = new Set(['/', '/laravel', ...Object.keys(ICONS)]);

const api = new Elysia()
    .post('/deploy', DeployController.handleDeploy, {
        body: t.Object({
            repoUrl: t.String({ minLength: 1 }),
            branch: t.String(),
            username: t.Optional(t.String()),
            token: t.Optional(t.String()),
            runtimes: t.Array(t.String()),
            bashScript: t.Optional(t.String()),
            appPort: t.Optional(t.Integer()),
            domain: t.Optional(t.String()),
        }),
    })
    .post('/api/laravel/install', LaravelController.install, {
        body: t.Object({
            targetPath: t.String({ minLength: 1 }),
            dbName: t.Optional(t.String()),
        }),
    })
    .get('/api/jobs/:id', ({ params, query, set }) => {
        const job = getJob(params.id);
        if (!job) {
            set.status = 404;
            return { success: false, output: 'Job tidak ditemukan.' };
        }
        let offset = Number(query.offset ?? 0) || 0;
        if (offset > job.log.length) offset = 0;
        return { status: job.status, log: job.log.slice(offset), offset: job.log.length };
    });

new Elysia({ serve: { idleTimeout: 120 } })
    // Cek token sebelum apa pun (termasuk validasi body), kecuali halaman HTML.
    .onRequest(({ request }) => {
        if (PUBLIC_PAGES.has(new URL(request.url).pathname)) return;
        if (!authorized(request.headers.get('authorization') ?? undefined)) {
            return Response.json({ success: false, output: 'Unauthorized: token deployer salah atau belum diisi.' }, { status: 401 });
        }
    })
    .get('/', () => Bun.file(path.join(PUBLIC_DIR, 'index.html')))
    .get('/laravel', () => Bun.file(path.join(PUBLIC_DIR, 'laravel.html')))
    .get('/favicon.ico', () => Bun.file(path.join(PUBLIC_DIR, ICONS['/favicon.ico'])))
    .get('/favicon.svg', () => Bun.file(path.join(PUBLIC_DIR, ICONS['/favicon.svg'])))
    .get('/manifest.webmanifest', () =>
        new Response(Bun.file(path.join(PUBLIC_DIR, ICONS['/manifest.webmanifest'])), {
            headers: { 'Content-Type': 'application/manifest+json' },
        }),
    )
    .get('/icons/:file', ({ params, set }) => {
        const file = ICONS[`/icons/${params.file}`];
        if (!file) {
            set.status = 404;
            return 'Not found';
        }
        return Bun.file(path.join(PUBLIC_DIR, file));
    })
    .use(api)
    .listen({ port: PORT, hostname: HOST });

console.log(`Deployer engine active on http://${HOST}:${PORT}`);
