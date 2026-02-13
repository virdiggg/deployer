import { Elysia, t } from 'elysia'
import { $ } from 'bun'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'path'
import { staticPlugin } from '@elysiajs/static'

const app = new Elysia()
    .use(staticPlugin())
    .post('/deploy', async ({ body }) => {
        const { repoUrl, branch, username, token, runtimes, bashScript } = body;
        const authRepo = repoUrl.replace('https://', `https://${username}:${token}@`);
        const deployId = `deploy_${Date.now()}`;
        const repoName = repoUrl.split('/').pop()?.replace('.git', '') || 'my-app';

        const baseDeployPath = path.resolve(`./deployments/`);
        const finalRepoPath = path.join(baseDeployPath, repoName);

        let prepLog = `--- Setup ID: ${deployId} ---\n`;

        try {
            await mkdir(baseDeployPath, { recursive: true });
            await mkdir(finalRepoPath, { recursive: true });

            const result = await $`
                cd ${baseDeployPath} && \
                git clone -b ${branch} ${authRepo} ${repoName} && \
                cd ${repoName} && \
                echo "--- System: Environment Ready ---" && \
                bash -c ${bashScript}
            `.text();

            for (const rt of runtimes) {
                if (rt === 'npm') {
                    const hasNode = (await $`command -v node`.quiet()).exitCode === 0;
                    if (!hasNode) {
                        prepLog += "Installing Node.js via NVM/NodeSource...\n";
                        await $`curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash - && sudo apt-get install -y nodejs`;
                    }
                }

                if (rt === 'python') {
                    const hasPy = (await $`command -v python3`.quiet()).exitCode === 0;
                    if (!hasPy) {
                        prepLog += "Installing Python3...\n";
                        await $`sudo apt-get update && sudo apt-get install -y python3 python3-pip python3-venv`;
                    }
                }

                if (rt === 'nginx') {
                    if ((await $`command -v nginx`.quiet()).exitCode !== 0) {
                        prepLog += "Installing Nginx...\n";
                        await $`sudo apt-get update && sudo apt-get install -y nginx`;
                    }
                    const nginxConfig = `
server {
    listen 80;
    server_name ${deployId}.local;
    root ${finalRepoPath};
    index index.html index.php;
    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }
}`;
                    await $`echo ${nginxConfig} | sudo tee /etc/nginx/sites-available/${deployId}`;
                    prepLog += `Nginx config created at /etc/nginx/sites-available/${deployId}\n`;
                }

                if (rt === 'frankenphp') {
                    prepLog += "Configuring FrankenPHP with Docker for Laravel...\n";

                    if ((await $`command -v docker`.quiet()).exitCode !== 0) {
                        prepLog += "Installing Docker...\n";
                        await $`curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker $USER`;
                    }

                    const frankenphpPath = `${baseDeployPath}/frankenphp`
                    await mkdir(frankenphpPath, { recursive: true });

                    const dockerfileContent = `FROM dunglas/frankenphp
RUN install-php-extensions ctype curl dom fileinfo filter hash mbstring openssl pcre pdo pdo_mysql session tokenizer xml bcmath zip
WORKDIR /app
COPY . /app
# ENV FRANKENPHP_CONFIG="worker ./app/public/index.php"
RUN chown -R www-data:www-data storage bootstrap/cache
CMD ["frankenphp", "php-server", "--root", "public/"]`;

                    await Bun.write(`${frankenphpPath}/Dockerfile`, dockerfileContent);

                    const dockerRunScript = `
docker build -t app-${repoName}-${deployId} ${finalRepoPath}
docker create --name run-${repoName}-${deployId} -p 8080:8000 app-${repoName}-${deployId}
`;

                    await $`bash -c ${dockerRunScript}`;
                    prepLog += `FrankenPHP Docker Image built. Container 'run-${repoName}-${deployId}' created on port 8080.\n`;
                    const caddyfile = `
{
    frankenphp
}
:8080 {
    root * ${finalRepoPath}
    php_server
}`;
                    await writeFile(`${frankenphpPath}/Caddyfile`, caddyfile);
                    prepLog += "FrankenPHP Caddyfile generated in project root.\n";
                }

                if (rt === 'mysql') {
                    if ((await $`command -v mysql`.quiet()).exitCode !== 0) {
                        prepLog += "Installing MySQL...\n";
                        await $`sudo apt-get install -y mysql-server`;
                    }
                    await $`sudo mysql -e "CREATE USER IF NOT EXISTS 'supersuper'@'localhost' IDENTIFIED BY 'defaultsuper'; GRANT ALL PRIVILEGES ON *.* TO 'supersuper'@'localhost' WITH GRANT OPTION; FLUSH PRIVILEGES;"`;
                    prepLog += "MySQL User 'supersuper' created.\n";
                }

                if (rt === 'postgresql') {
                    if ((await $`command -v psql`.quiet()).exitCode !== 0) {
                        prepLog += "Installing PostgreSQL...\n";
                        await $`sudo apt-get install -y postgresql postgresql-contrib`;
                    }
                    await $`sudo -u postgres psql -c "CREATE USER supersuper WITH PASSWORD 'defaultsuper' SUPERUSER;"`.quiet();
                    prepLog += "PostgreSQL Superuser 'supersuper' created.\n";
                }

                if (rt === 'redis') {
                    if ((await $`command -v redis-server`.quiet()).exitCode !== 0) {
                        prepLog += "Installing Redis...\n";
                        await $`sudo apt-get install -y redis-server`;
                    }
                    prepLog += "Redis installed.\n";
                }
            }
            return { success: true, output: prepLog + "\n" + result };
        } catch (err: any) {
            return { success: false, output: err.stderr?.toString() || err.message };
        }
    }, {
        body: t.Object({
            repoUrl: t.String(),
            username: t.String(),
            token: t.String(),
            branch: t.String(),
            runtimes: t.Array(t.String()),
            bashScript: t.String()
        })
    })
    .get('/', () => Bun.file('public/index.html'))
    .listen(3000);

console.log(`Deployer engine active on port 3000`);