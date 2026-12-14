// Keep workers warm across animation frames. One outstanding block per worker
// bounds cancellation latency and prevents old frames filling the queue.
const solveEcBlocks = ((createEcSolver) => {
    const local = createEcSolver();
    const idle = [];
    const limit = Math.min(4, Math.max(1, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
    let disabled = typeof Worker === 'undefined';
    let live = 0;

    function acquire() {
        if (disabled) return null;
        if (idle.length) return idle.pop();
        if (live >= limit) return null;
        try {
            const source = 'const solve = (' + createEcSolver.toString() +
                ')(); self.onmessage = e => self.postMessage(solve(e.data));';
            const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
            try {
                const worker = new Worker(url);
                live++;
                return worker;
            } finally {
                URL.revokeObjectURL(url);
            }
        } catch (error) {
            disabled = true;
            console.warn('EC worker unavailable, using local solver', error);
            return null;
        }
    }

    function dispatch(worker, job) {
        return new Promise((resolve, reject) => {
            worker.onmessage = e => resolve(e.data);
            worker.onerror = worker.onmessageerror = reject;
            worker.postMessage(job);
        });
    }

    return async function run(jobs, canceled, progress) {
        const results = new Array(jobs.length);
        let next = 0, done = 0;
        async function consume() {
            let worker = acquire();
            let lastYield = performance.now();
            try {
                while (next < jobs.length && !canceled()) {
                    const i = next++;
                    if (worker) {
                        try {
                            results[i] = await dispatch(worker, jobs[i]);
                        } catch (error) {
                            worker.terminate();
                            worker = null;
                            live--;
                            disabled = true;
                            console.warn('EC worker failed, using local solver', error);
                        }
                    }
                    if (!worker) {
                        results[i] = local(jobs[i]);
                        if (performance.now() - lastYield >= 8) {
                            await new Promise(resolve => setTimeout(resolve, 0));
                            lastYield = performance.now();
                        }
                    }
                    done++;
                    if (!canceled()) progress?.(done, jobs.length);
                }
            } finally {
                if (worker) {
                    worker.onmessage = worker.onerror = worker.onmessageerror = null;
                    idle.push(worker);
                }
            }
        }
        const lanes = Math.min(disabled ? 1 : limit, jobs.length);
        await Promise.all(Array.from({ length: lanes }, consume));
        return canceled() ? null : results;
    };
})(typeof module !== 'undefined' ? require('./solver.js') : createEcSolver);

if (typeof module !== 'undefined') module.exports = solveEcBlocks;
