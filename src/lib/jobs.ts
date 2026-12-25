import { hostCmd, hostEnv, spawnOpts } from './host';

export type JobStatus = 'running' | 'success' | 'failed';

export interface Job {
    id: string;
    status: JobStatus;
    log: string;
    startedAt: number;
    finishedAt?: number;
    /** String rahasia (token, password) yang disensor dari log. */
    secrets: string[];
}

const jobs = new Map<string, Job>();
const MAX_JOBS = 50;
const MAX_LOG = 2_000_000;

function redact(job: Job, text: string): string {
    for (const s of job.secrets) {
        if (s) text = text.split(s).join('***');
    }
    return text;
}

export function append(job: Job, text: string) {
    job.log += redact(job, text);
    if (job.log.length > MAX_LOG) job.log = '...[log dipotong]...\n' + job.log.slice(-MAX_LOG);
}

export function getJob(id: string): Job | undefined {
    return jobs.get(id);
}

/** Lock per key (mis. nama repo) supaya dua deploy repo yang sama tidak jalan bersamaan. */
const locks = new Set<string>();

export function startJob(
    prefix: string,
    lockKey: string,
    secrets: string[],
    work: (job: Job) => Promise<void>,
): Job {
    if (locks.has(lockKey)) {
        throw new Error(`Proses untuk "${lockKey}" masih berjalan. Tunggu sampai selesai.`);
    }

    const job: Job = {
        id: `${prefix}_${Date.now()}`,
        status: 'running',
        log: '',
        startedAt: Date.now(),
        secrets: secrets.filter(Boolean),
    };
    jobs.set(job.id, job);

    // Buang job lama
    if (jobs.size > MAX_JOBS) {
        const oldest = [...jobs.values()].filter(j => j.status !== 'running').sort((a, b) => a.startedAt - b.startedAt)[0];
        if (oldest) jobs.delete(oldest.id);
    }

    locks.add(lockKey);
    work(job)
        .then(() => {
            job.status = 'success';
            append(job, '\n✔ Selesai.\n');
        })
        .catch((err: any) => {
            job.status = 'failed';
            append(job, `\n✘ GAGAL: ${err?.message ?? err}\n`);
            console.error(`[${job.id}]`, err);
        })
        .finally(() => {
            job.finishedAt = Date.now();
            locks.delete(lockKey);
        });

    return job;
}

export interface RunOptions {
    cwd?: string;
    env?: Record<string, string>;
    /** Jangan lempar error kalau exit code != 0. */
    allowFail?: boolean;
    /** Jangan tampilkan command di log. */
    silent?: boolean;
}

/** Jalankan command, stream stdout/stderr ke log job. Return exit code. */
export async function run(job: Job, cmd: string[], opts: RunOptions = {}): Promise<number> {
    if (!opts.silent) append(job, `$ ${cmd.join(' ')}\n`);

    const proc = Bun.spawn(hostCmd(cmd, opts.cwd), {
        ...spawnOpts(opts.cwd),
        env: hostEnv({ DEBIAN_FRONTEND: 'noninteractive', GIT_TERMINAL_PROMPT: '0', ...opts.env }),
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
    });

    const pump = async (stream: ReadableStream<Uint8Array>) => {
        const decoder = new TextDecoder();
        for await (const chunk of stream) append(job, decoder.decode(chunk, { stream: true }));
    };

    await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    const code = await proc.exited;

    if (code !== 0 && !opts.allowFail) {
        throw new Error(`Command gagal (exit ${code}): ${cmd[0]} ${cmd[1] ?? ''}`.trim());
    }
    return code;
}

/** Jalankan script bash (string). */
export function sh(job: Job, script: string, opts: RunOptions = {}): Promise<number> {
    return run(job, ['bash', '-c', script], opts);
}
