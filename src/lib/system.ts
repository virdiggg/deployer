import { existsSync, readFileSync } from 'node:fs';
import { HOST_USER, IN_CONTAINER, hostCmd, hostEnv, hostPath } from './host';

export type PkgManager = 'apt' | 'dnf' | 'pacman';

/** Prefix for commands that need root. Empty when already running as root. */
const IS_ROOT = IN_CONTAINER ? HOST_USER === 'root' : process.getuid?.() === 0;
export const SUDO: string[] = IS_ROOT ? [] : ['sudo', '-n'];

/** Cek command ada di PATH (milik host kalau jalan di container). */
export function has(cmd: string): boolean {
    if (!IN_CONTAINER) return Bun.which(cmd) !== null;
    const r = Bun.spawnSync(hostCmd(['sh', '-c', 'command -v "$1"', 'sh', cmd]), { env: hostEnv(), stdout: 'ignore', stderr: 'ignore' });
    return r.exitCode === 0;
}

export type ContainerEngine = 'podman' | 'docker';

/** Engine untuk container aplikasi (FrankenPHP). Default podman. */
export function containerEngine(): ContainerEngine {
    return process.env.CONTAINER_ENGINE === 'docker' ? 'docker' : 'podman';
}

export function detectPkgManager(): PkgManager {
    if (has('apt-get')) return 'apt';
    if (has('dnf')) return 'dnf';
    if (has('pacman')) return 'pacman';
    throw new Error('Package manager tidak dikenali (butuh apt-get, dnf, atau pacman).');
}

export function osId(): string {
    const file = hostPath('/etc/os-release');
    if (!existsSync(file)) return 'unknown';
    const m = readFileSync(file, 'utf8').match(/^ID="?([^"\n]+)"?/m);
    return m?.[1] ?? 'unknown';
}

/** Nama paket berbeda per distro. */
export const PACKAGES: Record<string, Record<PkgManager, string[]>> = {
    node: { apt: ['nodejs'], dnf: ['nodejs', 'npm'], pacman: ['nodejs', 'npm'] },
    python: {
        apt: ['python3', 'python3-pip', 'python3-venv'],
        dnf: ['python3', 'python3-pip'],
        pacman: ['python', 'python-pip'],
    },
    podman: { apt: ['podman'], dnf: ['podman'], pacman: ['podman'] },
    nginx: { apt: ['nginx'], dnf: ['nginx'], pacman: ['nginx'] },
    redis: { apt: ['redis-server'], dnf: ['redis'], pacman: ['redis'] },
    php: {
        apt: ['php-cli', 'php-curl', 'php-mbstring', 'php-xml', 'php-zip', 'php-bcmath', 'php-intl', 'php-sqlite3', 'php-mysql', 'php-pgsql', 'unzip'],
        dnf: ['php-cli', 'php-mbstring', 'php-xml', 'php-pdo', 'php-bcmath', 'php-intl', 'php-pgsql', 'php-mysqlnd', 'php-process', 'unzip'],
        pacman: ['php', 'php-pgsql', 'php-intl', 'php-sqlite', 'unzip'],
    },
};

export function redisService(pm: PkgManager): string {
    return pm === 'apt' ? 'redis-server' : 'redis';
}
