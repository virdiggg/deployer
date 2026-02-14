import { Elysia, t } from 'elysia';
import { staticPlugin } from '@elysiajs/static';
import { DeployController } from './controllers/DeployController';
import { LaravelController } from './controllers/LaravelController';

const app = new Elysia()
    .use(staticPlugin())
    .get('/', () => Bun.file('public/index.html'))
    .get('/laravel', () => Bun.file('public/laravel.html'))
    .post('/deploy', DeployController.handleDeploy, {
        body: t.Object({
            repoUrl: t.String(),
            username: t.String(),
            token: t.String(),
            branch: t.String(),
            runtimes: t.Array(t.String()),
            bashScript: t.String()
        })
    })
    .post('/api/laravel/install', LaravelController.install, {
        body: t.Object({
            targetPath: t.String()
        })
    })
    .listen(3000);

console.log(`Deployer engine active on port 3000`);