/**
 * Eksekusi di host.
 *
 * Deployer bisa jalan langsung di host (systemd + bun) atau di dalam container Podman.
 * Mode container (DEPLOYER_HOST_EXEC=1) butuh `--privileged --pid=host --network=host`:
 * - setiap command dijalankan di host lewat `nsenter -t 1` (lalu `runuser` ke HOST_USER),
 * - akses file host lewat /proc/1/root (root filesystem milik PID 1 host).
 * Jadi container hanya membawa runtime Bun; git, bash, paket, nginx, podman, psql semuanya milik host.
 */
import { chown } from 'node:fs/promises';

export const IN_CONTAINER = process.env.DEPLOYER_HOST_EXEC === '1';

/** User host yang menjalankan command (kosong/root = jalan sebagai root). */
export const HOST_USER = IN_CONTAINER ? (process.env.HOST_USER || 'root') : '';
const HOST_UID = Number(process.env.HOST_UID || 0);
const HOST_GID = Number(process.env.HOST_GID || 0);

const HOST_PATH = process.env.HOST_PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

/** Path host → path yang bisa dibuka oleh proses ini. */
export function hostPath(p: string): string {
    return IN_CONTAINER ? `/proc/1/root${p}` : p;
}

/** Bungkus command supaya jalan di host (no-op kalau tidak di container). */
export function hostCmd(cmd: string[], cwd?: string): string[] {
    if (!IN_CONTAINER) return cmd;
    const pre = ['nsenter', '-t', '1', '-m', '-u', '-i', '-n', '-p'];
    if (cwd) pre.push(`--wd=${cwd}`);
    pre.push('--');
    if (HOST_USER !== 'root') pre.push('runuser', '-u', HOST_USER, '--');
    return [...pre, ...cmd];
}

/** Environment untuk command host. */
export function hostEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env, ...extra };
    if (IN_CONTAINER) {
        env.PATH = HOST_PATH;
        if (process.env.HOST_HOME) env.HOME = process.env.HOST_HOME;
    }
    return env;
}

/** Opsi Bun.spawn: di container, cwd ditangani nsenter (path-nya tidak ada di container). */
export function spawnOpts(cwd?: string) {
    return IN_CONTAINER ? {} : { cwd };
}

/** File yang dibuat proses ini (root di container) diserahkan ke HOST_USER. */
export async function giveToHostUser(p: string) {
    if (IN_CONTAINER && HOST_UID) await chown(hostPath(p), HOST_UID, HOST_GID);
}
