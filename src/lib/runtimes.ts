import { append, run, sh, type Job } from './jobs';
import { SUDO, PACKAGES, containerEngine, detectPkgManager, has, osId, redisService, type PkgManager } from './system';

let aptUpdated = false;

async function install(job: Job, pkgs: string[]) {
    const pm = detectPkgManager();
    if (pm === 'apt') {
        if (!aptUpdated) {
            await run(job, [...SUDO, 'apt-get', 'update']);
            aptUpdated = true;
        }
        await run(job, [...SUDO, 'apt-get', 'install', '-y', ...pkgs]);
    } else if (pm === 'dnf') {
        await run(job, [...SUDO, 'dnf', 'install', '-y', ...pkgs]);
    } else {
        await run(job, [...SUDO, 'pacman', '-S', '--noconfirm', '--needed', ...pkgs]);
    }
}

async function enableService(job: Job, name: string) {
    await run(job, [...SUDO, 'systemctl', 'enable', '--now', name]);
}

function pkgs(key: string, pm: PkgManager): string[] {
    return PACKAGES[key]![pm];
}

export async function ensureNode(job: Job) {
    if (has('node') && has('npm')) return append(job, '• Node.js sudah terpasang.\n');
    append(job, '• Menginstall Node.js...\n');
    const pm = detectPkgManager();
    if (pm === 'apt') {
        // Versi nodejs bawaan Debian/Ubuntu sering terlalu lama → pakai NodeSource.
        await sh(job, `curl -fsSL https://deb.nodesource.com/setup_22.x | ${SUDO.join(' ')} bash -`);
        aptUpdated = true;
        await install(job, ['nodejs']);
    } else {
        await install(job, pkgs('node', pm));
    }
}

export async function ensurePython(job: Job) {
    if (has('python3')) return append(job, '• Python 3 sudah terpasang.\n');
    append(job, '• Menginstall Python 3...\n');
    await install(job, pkgs('python', detectPkgManager()));
}

export async function ensureRedis(job: Job) {
    const pm = detectPkgManager();
    if (!has('redis-server')) {
        append(job, '• Menginstall Redis...\n');
        await install(job, pkgs('redis', pm));
    } else {
        append(job, '• Redis sudah terpasang.\n');
    }
    await enableService(job, redisService(pm));
}

export async function ensureNginx(job: Job) {
    if (!has('nginx')) {
        append(job, '• Menginstall Nginx...\n');
        await install(job, pkgs('nginx', detectPkgManager()));
    } else {
        append(job, '• Nginx sudah terpasang.\n');
    }
    await enableService(job, 'nginx');
}

export async function ensurePhp(job: Job) {
    if (!has('php')) {
        append(job, '• Menginstall PHP & ekstensi...\n');
        const pm = detectPkgManager();
        if (pm === 'apt' && osId() === 'ubuntu') {
            // PHP bawaan Ubuntu LTS lama (< 8.2) tidak cukup untuk Laravel terbaru.
            await install(job, ['software-properties-common']);
            await run(job, [...SUDO, 'add-apt-repository', '-y', 'ppa:ondrej/php']);
            await run(job, [...SUDO, 'apt-get', 'update']);
        }
        await install(job, pkgs('php', pm));
    } else {
        append(job, '• PHP sudah terpasang.\n');
    }

    if (!has('composer')) {
        append(job, '• Menginstall Composer...\n');
        await sh(job, [
            'set -e',
            'TMP=$(mktemp -d)',
            'curl -fsSL https://getcomposer.org/installer -o "$TMP/composer-setup.php"',
            `${SUDO.join(' ')} php "$TMP/composer-setup.php" --install-dir=/usr/local/bin --filename=composer`,
            'rm -rf "$TMP"',
        ].join('\n'));
    } else {
        append(job, '• Composer sudah terpasang.\n');
    }
}

/** Pastikan engine container (podman/docker, lihat CONTAINER_ENGINE) terpasang. Return nama command-nya. */
export async function ensureContainerEngine(job: Job): Promise<string> {
    const engine = containerEngine();
    if (engine === 'podman') {
        if (has('podman')) {
            append(job, '• Podman sudah terpasang.\n');
        } else {
            append(job, '• Menginstall Podman...\n');
            await install(job, pkgs('podman', detectPkgManager()));
        }
        // Menyalakan ulang container --restart=always setelah reboot.
        await run(job, [...SUDO, 'systemctl', 'enable', 'podman-restart.service'], { allowFail: true });
        return 'podman';
    }

    if (has('docker')) {
        append(job, '• Docker sudah terpasang.\n');
    } else {
        append(job, '• Menginstall Docker...\n');
        await sh(job, `curl -fsSL https://get.docker.com | ${SUDO.join(' ')} sh`);
    }
    await enableService(job, 'docker');
    return 'docker';
}
