// Keep workers warm. Each worker handles a single block or one animation frame.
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
            const source = 'const solve = (' + createEcSolver.toString() + ')();' + `
                self.onmessage = ({data}) => {
                    if (!Array.isArray(data)) return self.postMessage(solve(data));
                    const results = data.map((job, index) => {
                        const result = solve(job);
                        self.postMessage({ done: index + 1 });
                        return result;
                    });
                    self.postMessage(results);
                };`;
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

    // Send the block list once per frame to avoid a round trip per block.
    async function runFrame(jobs, canceled, progress) {
        if (canceled()) return null;
        const worker = acquire();
        if (!worker) return run(jobs, canceled, progress, 1);
        try {
            const results = await new Promise((resolve, reject) => {
                worker.onmessage = ({ data }) => {
                    if (Array.isArray(data)) resolve(data);
                    else if (!canceled()) progress?.(data.done, jobs.length);
                };
                worker.onerror = worker.onmessageerror = reject;
                worker.postMessage(jobs);
            });
            worker.onmessage = worker.onerror = worker.onmessageerror = null;
            idle.push(worker);
            return canceled() ? null : results;
        } catch (error) {
            worker.terminate();
            live--;
            disabled = true;
            console.warn('Frame worker failed, using local solver', error);
            return run(jobs, canceled, progress, 1);
        }
    }

    async function run(jobs, canceled, progress, maxWorkers = limit) {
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
        const lanes = Math.min(disabled ? 1 : maxWorkers, jobs.length);
        await Promise.all(Array.from({ length: lanes }, consume));
        return canceled() ? null : results;
    }
    run.frame = runFrame;
    run.frameLimit = () => disabled ? 1 : limit;
    return run;
})(typeof module !== 'undefined' ? require('./solver.js') : createEcSolver);

if (typeof module !== 'undefined') module.exports = solveEcBlocks;
